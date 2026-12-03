import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createBreakerState, hashTreeState, recordAttempt } from "./harness/circuit-breaker.mjs";
import { processMergeCandidate } from "./harness/merge-queue.mjs";
import { runUnattendedTask } from "./harness/unattended-runner.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function cleanGitEnv() {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_WORK_TREE;
  delete env.GIT_COMMON_DIR;
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function initTempRepo(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const env = cleanGitEnv();
  spawnSync("git", ["init", "-b", "main"], { cwd: dir, encoding: "utf8", env });
  spawnSync("git", ["config", "user.email", "test@example.com"], {
    cwd: dir,
    encoding: "utf8",
    env,
  });
  spawnSync("git", ["config", "user.name", "Test Runner"], { cwd: dir, encoding: "utf8", env });
  fs.mkdirSync(path.join(dir, "apps/admin-web/src/views"), { recursive: true });
  fs.mkdirSync(path.join(dir, "apps/admin-web/tests"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "apps/admin-web/src/views/badge.mjs"),
    "export function badgeLabel(n) { return String(n); }\n",
  );
  spawnSync("git", ["add", "."], { cwd: dir, env });
  spawnSync("git", ["commit", "-m", "init"], { cwd: dir, env });
  return { dir, env };
}

function gitHead(dir, env) {
  return spawnSync("git", ["rev-parse", "refs/heads/main"], {
    cwd: dir,
    encoding: "utf8",
    env,
  }).stdout.trim();
}

test("circuit-breaker trips deterministically on same-error, oscillation, blast-radius, and timeout", () => {
  // 1. Same error with varying timestamps/durations still normalizes to same signature and trips at 3
  const s1 = createBreakerState({ max_same_error_retries: 3 }, 1_000);
  const r1 = recordAttempt(s1, { errorOutput: "TypeError: x at 12ms /tmp/a/foo.ts", nowMs: 2_000 });
  const r2 = recordAttempt(s1, { errorOutput: "TypeError: x at 98ms /tmp/b/bar.ts", nowMs: 3_000 });
  const r3 = recordAttempt(s1, { errorOutput: "TypeError: x at 45ms /tmp/c/baz.ts", nowMs: 4_000 });
  assert.equal(r1.tripped, false);
  assert.equal(r2.tripped, false);
  assert.equal(r3.tripped, true);
  assert.equal(r3.code, "CIRCUIT_BREAKER_SAME_ERROR");

  // 2. Oscillation guard: H1 -> H2 -> H1 trips immediately
  const s2 = createBreakerState({ max_oscillation_window: 2, max_same_error_retries: 5 }, 1_000);
  const h1 = hashTreeState("diff-state-1");
  const h2 = hashTreeState("diff-state-2");
  assert.equal(
    recordAttempt(s2, { errorOutput: "err1", treeStateHash: h1, nowMs: 2_000 }).tripped,
    false,
  );
  assert.equal(
    recordAttempt(s2, { errorOutput: "err2", treeStateHash: h2, nowMs: 3_000 }).tripped,
    false,
  );
  const osc = recordAttempt(s2, { errorOutput: "err3", treeStateHash: h1, nowMs: 4_000 });
  assert.equal(osc.tripped, true);
  assert.equal(osc.code, "CIRCUIT_BREAKER_OSCILLATION");

  // 3. Blast radius guard
  const s3 = createBreakerState({ max_non_test_files: 5 }, 1_000);
  const blast = recordAttempt(s3, { nonTestFileCount: 6, nowMs: 2_000 });
  assert.equal(blast.tripped, true);
  assert.equal(blast.code, "CIRCUIT_BREAKER_BLAST_RADIUS");

  // 4. Timeout guard with injected clock
  const s4 = createBreakerState({ max_duration_min: 10 }, 100_000);
  const timeout = recordAttempt(s4, { nowMs: 100_000 + 11 * 60_000 });
  assert.equal(timeout.tripped, true);
  assert.equal(timeout.code, "CIRCUIT_BREAKER_TIMEOUT");
});

test("merge-queue auto-merges LOW risk to local main only, defers CRITICAL, and rolls back on conflict or failed verify", () => {
  const { dir, env } = initTempRepo("pcr_merge_queue_test_");
  try {
    const initialSha = gitHead(dir, env);

    // Case 1: CRITICAL branch -> DEFERRED_TO_HUMAN_REVIEW (main untouched)
    spawnSync("git", ["checkout", "-b", "unattended/critical-quota"], { cwd: dir, env });
    fs.mkdirSync(path.join(dir, "apps/server/src/modules/quota"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "apps/server/src/modules/quota/ledger.ts"),
      "export const x = 1;\n",
    );
    spawnSync("git", ["add", "."], { cwd: dir, env });
    spawnSync("git", ["commit", "-m", "touch quota"], { cwd: dir, env });
    spawnSync("git", ["checkout", "main"], { cwd: dir, env });

    const criticalRes = processMergeCandidate({
      repoDir: dir,
      branchRef: "unattended/critical-quota",
      targetBranch: "main",
      allowPaths: ["apps/server/src/modules/quota/"],
    });
    assert.equal(criticalRes.ok, true);
    assert.equal(criticalRes.action, "DEFERRED_TO_HUMAN_REVIEW");
    assert.equal(criticalRes.tier, "CRITICAL");
    assert.equal(criticalRes.merged, false);
    assert.equal(criticalRes.push_remote, false);
    assert.equal(gitHead(dir, env), initialSha);

    // Case 2: LOW branch with genuine verify-red test -> AUTO_MERGED_LOCAL_MAIN
    spawnSync("git", ["checkout", "-b", "unattended/low-badge"], { cwd: dir, env });
    fs.writeFileSync(
      path.join(dir, "apps/admin-web/src/views/badge.mjs"),
      'export function badgeLabel(n) { return "count:" + String(n); }\n',
    );
    fs.writeFileSync(
      path.join(dir, "apps/admin-web/tests/badge.test.mjs"),
      "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { badgeLabel } from '../src/views/badge.mjs';\ntest('formats badge', () => { assert.equal(badgeLabel(3), 'count:3'); });\n",
    );
    spawnSync("git", ["add", "."], { cwd: dir, env });
    spawnSync("git", ["commit", "-m", "update badge label"], { cwd: dir, env });
    spawnSync("git", ["checkout", "main"], { cwd: dir, env });

    // Case 2a: Post-merge verification failure must roll back without touching main
    const failedVerify = processMergeCandidate({
      repoDir: dir,
      branchRef: "unattended/low-badge",
      targetBranch: "main",
      allowPaths: ["apps/admin-web/src/views/", "apps/admin-web/tests/"],
      verifyCommands: [{ cmd: "exit 1", expect_exit: 0 }],
    });
    assert.equal(failedVerify.ok, false);
    assert.equal(failedVerify.action, "BLOCKED_POST_MERGE_VERIFY_FAILED");
    assert.equal(gitHead(dir, env), initialSha);

    // Case 2b: Dirty main worktree protection must defer without overwriting user edits
    fs.writeFileSync(path.join(dir, "UNCOMMITTED_USER_NOTE.md"), "draft\n");
    const dirtyRes = processMergeCandidate({
      repoDir: dir,
      branchRef: "unattended/low-badge",
      targetBranch: "main",
      allowPaths: ["apps/admin-web/src/views/", "apps/admin-web/tests/"],
      verifyCommands: [{ cmd: "node --test apps/admin-web/tests/badge.test.mjs", expect_exit: 0 }],
    });
    assert.equal(dirtyRes.ok, false);
    assert.equal(dirtyRes.action, "DEFERRED_MAIN_WORKTREE_DIRTY");
    assert.equal(gitHead(dir, env), initialSha);
    fs.rmSync(path.join(dir, "UNCOMMITTED_USER_NOTE.md"));

    // Case 2c: Clean main -> auto-merge succeeds locally and never pushes
    const mergedRes = processMergeCandidate({
      repoDir: dir,
      branchRef: "unattended/low-badge",
      targetBranch: "main",
      allowPaths: ["apps/admin-web/src/views/", "apps/admin-web/tests/"],
      verifyCommands: [{ cmd: "node --test apps/admin-web/tests/badge.test.mjs", expect_exit: 0 }],
    });
    assert.equal(mergedRes.ok, true, JSON.stringify(mergedRes));
    assert.equal(mergedRes.action, "AUTO_MERGED_LOCAL_MAIN");
    assert.equal(mergedRes.merged, true);
    assert.equal(mergedRes.push_remote, false);
    assert.notEqual(gitHead(dir, env), initialSha);
    assert.equal(fs.existsSync(path.join(dir, "apps/admin-web/tests/badge.test.mjs")), true);

    // Case 3: Merge conflict rolls back cleanly
    spawnSync("git", ["checkout", "-b", "unattended/conflict-branch", initialSha], {
      cwd: dir,
      env,
    });
    fs.writeFileSync(
      path.join(dir, "apps/admin-web/src/views/badge.mjs"),
      'export function badgeLabel(n) { return "alt:" + String(n); }\n',
    );
    spawnSync("git", ["add", "."], { cwd: dir, env });
    spawnSync("git", ["commit", "-m", "conflicting badge"], { cwd: dir, env });
    spawnSync("git", ["checkout", "main"], { cwd: dir, env });

    const preConflictSha = gitHead(dir, env);
    const conflictRes = processMergeCandidate({
      repoDir: dir,
      branchRef: "unattended/conflict-branch",
      targetBranch: "main",
      allowPaths: ["apps/admin-web/src/views/"],
      skipVerifyRed: true,
    });
    assert.equal(conflictRes.ok, false);
    assert.equal(conflictRes.action, "BLOCKED_MERGE_CONFLICT");
    assert.equal(gitHead(dir, env), preConflictSha);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("unattended-runner orchestrates admission, LOW auto-merge DONE, same-error circuit-break BLOCKED, and NEEDS_HUMAN escalation", () => {
  const { dir, env } = initTempRepo("pcr_unattended_runner_");
  const metaDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_unattended_meta_"));
  const runsDir = path.join(metaDir, "runs");
  const cardsDir = path.join(metaDir, "cards");
  fs.mkdirSync(cardsDir, { recursive: true });

  try {
    // 1. Admission rejected card
    const badCardPath = path.join(cardsDir, "bad.json");
    fs.writeFileSync(
      badCardPath,
      JSON.stringify({
        version: 1,
        task_id: "bad-card-no-acc",
        type: "maintenance",
        goal: "Missing acceptance command",
        allowed_write_paths: ["apps/admin-web/src/views/"],
        acceptance_commands: [],
      }),
    );
    const badRes = runUnattendedTask({
      repoDir: dir,
      cardPath: badCardPath,
      executorCmd: "true",
      runsRoot: runsDir,
    });
    assert.equal(badRes.ok, false);
    assert.equal(badRes.handoff.status, "REJECTED_ADMISSION");

    // 2. Same-error circuit breaker trips on attempt 2 (budget=2)
    const loopCardPath = path.join(cardsDir, "loop.json");
    fs.writeFileSync(
      loopCardPath,
      JSON.stringify({
        version: 1,
        task_id: "same-error-loop",
        type: "maintenance",
        goal: "Simulate persistent failure to trip breaker",
        allowed_write_paths: ["apps/admin-web/src/views/"],
        acceptance_commands: [
          { label: "always fail", cmd: 'echo "ERR_BROKEN_INVARIANT" >&2; exit 1', expect_exit: 0 },
        ],
        budgets: { max_duration_min: 10, max_same_error_retries: 2, max_non_test_files: 5 },
      }),
    );
    const loopRes = runUnattendedTask({
      repoDir: dir,
      cardPath: loopCardPath,
      executorCmd: "true",
      runsRoot: runsDir,
    });
    assert.equal(loopRes.ok, false);
    assert.equal(loopRes.handoff.status, "BLOCKED");
    assert.equal(loopRes.handoff.blocker.kind, "CIRCUIT_BREAKER_SAME_ERROR");
    assert.equal(loopRes.handoff.attempts, 2);

    // 3. Executor escalates spec gap -> NEEDS_HUMAN immediately on attempt 1
    const gapCardPath = path.join(cardsDir, "gap.json");
    fs.writeFileSync(
      gapCardPath,
      JSON.stringify({
        version: 1,
        task_id: "spec-gap-escalate",
        type: "maintenance",
        goal: "Escalate ambiguous business rule",
        allowed_write_paths: ["apps/admin-web/src/views/"],
        acceptance_commands: [{ label: "noop", cmd: "true", expect_exit: 0 }],
      }),
    );
    const gapExec = `node -e 'require("fs").writeFileSync(process.env.PCR_AGENT_REPORT_PATH, JSON.stringify({ status: "NEEDS_HUMAN", blocker: { kind: "spec_gap", conflict: "missing threshold" } }))'`;
    const gapRes = runUnattendedTask({
      repoDir: dir,
      cardPath: gapCardPath,
      executorCmd: gapExec,
      runsRoot: runsDir,
    });
    assert.equal(gapRes.ok, false);
    assert.equal(gapRes.handoff.status, "NEEDS_HUMAN");
    assert.equal(gapRes.handoff.attempts, 1);

    // 4. Successful LOW-risk maintenance -> external runner verifies & auto-merges locally -> DONE
    const okCardPath = path.join(cardsDir, "ok-low.json");
    fs.writeFileSync(
      okCardPath,
      JSON.stringify({
        version: 1,
        task_id: "low-badge-fix",
        type: "maintenance",
        goal: "Format badge label with prefix and regression test",
        allowed_write_paths: ["apps/admin-web/src/views/", "apps/admin-web/tests/"],
        acceptance_commands: [
          {
            label: "badge test",
            cmd: "node --test apps/admin-web/tests/badge.test.mjs",
            expect_exit: 0,
          },
        ],
      }),
    );
    const okExec = `node -e '
      const fs = require("fs");
      if (process.env.PCR_UNATTENDED !== "1") process.exit(99);
      fs.mkdirSync("apps/admin-web/tests", { recursive: true });
      fs.writeFileSync("apps/admin-web/src/views/badge.mjs", "export function badgeLabel(n) { return \\"v2:\\" + n; }\\n");
      fs.writeFileSync("apps/admin-web/tests/badge.test.mjs", "import test from \\"node:test\\";\\nimport assert from \\"node:assert/strict\\";\\nimport { badgeLabel } from \\"../src/views/badge.mjs\\";\\ntest(\\"v2\\", () => assert.equal(badgeLabel(7), \\"v2:7\\"));\\n");
    '`;
    const beforeSha = gitHead(dir, env);
    const okRes = runUnattendedTask({
      repoDir: dir,
      cardPath: okCardPath,
      executorCmd: okExec,
      runsRoot: runsDir,
    });
    assert.equal(okRes.ok, true, JSON.stringify(okRes.handoff));
    assert.equal(okRes.handoff.status, "DONE");
    assert.equal(okRes.handoff.delivery, "AUTO_MERGED_LOCAL_MAIN");
    assert.equal(okRes.handoff.push_remote, false);
    assert.notEqual(gitHead(dir, env), beforeSha);
    assert.equal(fs.existsSync(okRes.handoffPath), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(metaDir, { recursive: true, force: true });
  }
});

test("worktree fast gate covers CN+Intl iOS schemes and nightly-local.sh uses isolated worktree + step timeout", () => {
  const fastGateSrc = fs.readFileSync(
    path.join(ROOT, "scripts/run-worktree-fast-gate.mjs"),
    "utf8",
  );
  assert.match(fastGateSrc, /PostCommentsReaderCN/);
  assert.match(fastGateSrc, /PostCommentsReaderIntl/);

  const nightlyPath = path.join(ROOT, "scripts/nightly-local.sh");
  const syntaxRes = spawnSync("zsh", ["-n", nightlyPath], { cwd: ROOT, encoding: "utf8" });
  assert.equal(syntaxRes.status, 0, syntaxRes.stderr);

  const nightlySrc = fs.readFileSync(nightlyPath, "utf8");
  assert.match(nightlySrc, /worktree add --detach/);
  assert.match(nightlySrc, /PCR_NIGHTLY_STEP_TIMEOUT_SEC/);
  assert.match(nightlySrc, /PCR_REQUIRE_REAL_DB=1/);
  // The worktree must own its node_modules: symlinking the primary ones in lets pnpm
  // rewrite the primary links into the temp worktree (2026-12-02 nightly incident).
  assert.doesNotMatch(nightlySrc, /ln\s+-s[^\n]*node_modules/);
  assert.match(nightlySrc, /pnpm install --frozen-lockfile/);
  assert.match(nightlySrc, /check_primary_node_modules/);
});
