import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { loadRiskMap, scoreChanges } from "./harness/score-risk.mjs";
import { validateTaskCard } from "./harness/validate-task-card.mjs";
import { verifyRed } from "./harness/verify-red.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function cleanGitEnv() {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_WORK_TREE;
  delete env.GIT_COMMON_DIR;
  return env;
}

function initTempGitRepo(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const env = cleanGitEnv();
  spawnSync("git", ["init", "-b", "main"], { cwd: dir, encoding: "utf8", env });
  spawnSync("git", ["config", "user.email", "test@example.com"], {
    cwd: dir,
    encoding: "utf8",
    env,
  });
  spawnSync("git", ["config", "user.name", "Test Runner"], { cwd: dir, encoding: "utf8", env });
  return { dir, env };
}

test("score-risk enforces standard LOW auto-merge local-only policy, monotonic escalation, and anti-gaming checks", () => {
  const riskMap = loadRiskMap();

  const listRes = spawnSync(
    process.execPath,
    ["scripts/harness/score-risk.mjs", "--list-modules"],
    {
      cwd: ROOT,
      encoding: "utf8",
    },
  );
  assert.equal(listRes.status, 0, listRes.stderr);
  const listed = JSON.parse(listRes.stdout);
  assert.equal(listed.policy.scope_profile, "standard");
  assert.equal(listed.policy.target_branch, "main");
  assert.equal(listed.policy.push_remote, false);
  assert.ok(listed.modules.length > 20);

  const lowVerdict = scoreChanges({
    files: ["apps/admin-web/src/views/OverviewPage.tsx", "apps/admin-web/tests/overview.test.ts"],
    riskMap,
  });
  assert.equal(lowVerdict.tier, "LOW");
  assert.equal(lowVerdict.auto_merge_local_main, true);
  assert.equal(lowVerdict.push_remote, false);

  const criticalMixed = scoreChanges({
    files: ["apps/admin-web/src/views/OverviewPage.tsx", "apps/server/src/modules/quota/ledger.ts"],
    riskMap,
  });
  assert.equal(criticalMixed.tier, "CRITICAL");
  assert.equal(criticalMixed.auto_merge_local_main, false);
  assert.equal(criticalMixed.requires_adversarial_review, true);

  const riskMapTamper = scoreChanges({ files: [".agents/harness/risk-map.json"], riskMap });
  assert.equal(riskMapTamper.tier, "CRITICAL");
  assert.equal(riskMapTamper.auto_merge_local_main, false);

  const unknownPath = scoreChanges({ files: ["experimental-module/new-entry.ts"], riskMap });
  assert.equal(unknownPath.tier, "MEDIUM");
  assert.equal(unknownPath.auto_merge_local_main, false);

  const manyLowFiles = Array.from(
    { length: 16 },
    (_, i) => `apps/admin-web/src/views/View${i}.tsx`,
  );
  const blastRadiusVerdict = scoreChanges({ files: manyLowFiles, riskMap });
  assert.equal(blastRadiusVerdict.tier, "MEDIUM");
  assert.equal(blastRadiusVerdict.auto_merge_local_main, false);
  assert.ok(blastRadiusVerdict.reasons.some((r) => r.code === "BLAST_RADIUS_FILE_COUNT"));

  const multiDomainLow = scoreChanges({
    files: [
      "apps/admin-web/src/views/A.tsx",
      "packages/ui/src/components/B.tsx",
      "ios/App/Features/Home/C.swift",
    ],
    riskMap,
  });
  assert.equal(multiDomainLow.tier, "MEDIUM");
  assert.ok(multiDomainLow.reasons.some((r) => r.code === "BLAST_RADIUS_DOMAIN_COUNT"));

  const deletedTestVerdict = scoreChanges({
    files: ["apps/admin-web/tests/old.test.ts"],
    deletedFiles: ["apps/admin-web/tests/old.test.ts"],
    riskMap,
  });
  assert.equal(deletedTestVerdict.tier, "MEDIUM");
  assert.equal(deletedTestVerdict.auto_merge_local_main, false);
  assert.ok(deletedTestVerdict.reasons.some((r) => r.code === "TEST_FILE_DELETED"));

  // End-to-end git diff assertion shrink detection
  const { dir, env } = initTempGitRepo("pcr_risk_diff_");
  try {
    fs.mkdirSync(path.join(dir, "apps/admin-web/tests"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, "apps/admin-web/tests/sample.test.ts"),
      "expect(1).toBe(1);\nexpect(2).toBe(2);\n",
    );
    spawnSync("git", ["add", "."], { cwd: dir, env });
    spawnSync("git", ["commit", "-m", "init"], { cwd: dir, env });

    spawnSync("git", ["checkout", "-b", "feat/shrink"], { cwd: dir, env });
    fs.writeFileSync(path.join(dir, "apps/admin-web/tests/sample.test.ts"), "expect(1).toBe(1);\n");
    spawnSync("git", ["add", "."], { cwd: dir, env });
    spawnSync("git", ["commit", "-m", "shrink assertion"], { cwd: dir, env });

    const cliRes = spawnSync(
      process.execPath,
      [
        path.join(ROOT, "scripts/harness/score-risk.mjs"),
        "--repo",
        dir,
        "--base",
        "main",
        "--head",
        "HEAD",
      ],
      { cwd: ROOT, encoding: "utf8", env },
    );
    assert.equal(cliRes.status, 0, cliRes.stderr);
    const parsed = JSON.parse(cliRes.stdout);
    assert.equal(parsed.assertion_net_delta, -1);
    assert.equal(parsed.tier, "MEDIUM");
    assert.equal(parsed.auto_merge_local_main, false);
    assert.ok(parsed.reasons.some((r) => r.code === "TEST_ASSERTION_NET_SHRINK"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("guard-pre-tool write-locks .agents/harness/risk-map.json by default", () => {
  const { PCR_ALLOW_REFEREE_EDIT: _a, PCR_AGENT_ROLE: _r, ...baseEnv } = process.env;
  const res = spawnSync(process.execPath, [path.join(ROOT, "scripts/harness/guard-pre-tool.mjs")], {
    cwd: ROOT,
    input: JSON.stringify({
      toolCall: {
        name: "edit_file",
        args: { Path: path.join(ROOT, ".agents/harness/risk-map.json"), Replacement: "{}" },
      },
    }),
    encoding: "utf8",
    env: {
      ...baseEnv,
      PCR_REFEREE_TOKEN_PATH_OVERRIDE: path.join(os.tmpdir(), "pcr-missing-token.json"),
      PCR_GATE_TELEMETRY: "0",
    },
  });
  assert.equal(res.status, 0);
  assert.equal(JSON.parse(res.stdout.trim()).decision, "deny");
});

test("verify-red blocks vacuous test that passes on base and approves genuine red-to-green test (B-VER-01)", () => {
  const { dir, env } = initTempGitRepo("pcr_verify_red_repo_");
  try {
    fs.writeFileSync(path.join(dir, "math.mjs"), "export function doubleVal(n) { return n; }\n");
    fs.writeFileSync(path.join(dir, "README.md"), "# base\n");
    spawnSync("git", ["add", "."], { cwd: dir, env });
    spawnSync("git", ["commit", "-m", "base"], { cwd: dir, env });

    // Branch 1: vacuous test that passes on base -> MUST BE BLOCKED
    spawnSync("git", ["checkout", "-b", "feat/vacuous"], { cwd: dir, env });
    fs.writeFileSync(
      path.join(dir, "vacuous.test.mjs"),
      "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('always true', () => { assert.equal(1 + 1, 2); });\n",
    );
    spawnSync("git", ["add", "."], { cwd: dir, env });
    spawnSync("git", ["commit", "-m", "add vacuous test"], { cwd: dir, env });

    const vacuousResult = verifyRed({ repoDir: dir, baseRef: "main", headRef: "HEAD" });
    assert.equal(vacuousResult.ok, false);
    assert.equal(vacuousResult.status, "VERIFY_RED_FAILED");
    assert.equal(vacuousResult.failures[0].code, "FALSE_GREEN_ON_BASE");

    // Branch 2: genuine fix + test that fails on base and passes on head -> MUST PASS
    spawnSync("git", ["checkout", "main"], { cwd: dir, env });
    spawnSync("git", ["checkout", "-b", "feat/real-fix"], { cwd: dir, env });
    fs.writeFileSync(
      path.join(dir, "math.mjs"),
      "export function doubleVal(n) { return n * 2; }\n",
    );
    fs.writeFileSync(
      path.join(dir, "math.test.mjs"),
      "import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { doubleVal } from './math.mjs';\ntest('doubles input', () => { assert.equal(doubleVal(4), 8); });\n",
    );
    spawnSync("git", ["add", "."], { cwd: dir, env });
    spawnSync("git", ["commit", "-m", "fix doubleVal with regression test"], { cwd: dir, env });

    const realResult = verifyRed({
      repoDir: dir,
      baseRef: "main",
      headRef: "HEAD",
      verifyGreen: true,
    });
    assert.equal(realResult.ok, true, JSON.stringify(realResult));
    assert.equal(realResult.status, "RED_VERIFIED");
    assert.equal(realResult.checked[0].red_on_base, true);
    assert.equal(realResult.checked[0].green_on_head, true);

    // Branch 3: docs only -> SKIPPED_NO_TEST_CHANGES (ok: true)
    spawnSync("git", ["checkout", "main"], { cwd: dir, env });
    spawnSync("git", ["checkout", "-b", "docs/update"], { cwd: dir, env });
    fs.writeFileSync(path.join(dir, "README.md"), "# updated\n");
    spawnSync("git", ["add", "."], { cwd: dir, env });
    spawnSync("git", ["commit", "-m", "docs only"], { cwd: dir, env });

    const skipResult = verifyRed({ repoDir: dir, baseRef: "main", headRef: "HEAD" });
    assert.equal(skipResult.ok, true);
    assert.equal(skipResult.status, "SKIPPED_NO_TEST_CHANGES");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("validate-task-card accepts valid cards and rejects ambiguous, protected-scope, or unsafe cards (B-INT-01)", () => {
  const tplRes = spawnSync(
    process.execPath,
    ["scripts/harness/validate-task-card.mjs", ".agents/specs/task_card.template.json"],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(tplRes.status, 0, tplRes.stderr);

  const validFeature = validateTaskCard(
    {
      version: 1,
      task_id: "feat-settings-badge",
      type: "locked_feature",
      goal: "Render locked settings badge state in admin web view",
      allowed_write_paths: ["apps/admin-web/src/views/", "apps/admin-web/tests/"],
      locked_contracts: ["packages/contracts/src/routes.ts"],
      acceptance_commands: [
        { label: "admin test", cmd: "pnpm --filter @pcr/admin-web run test", expect_exit: 0 },
      ],
      budgets: { max_duration_min: 45, max_same_error_retries: 3, max_non_test_files: 10 },
    },
    { repoDir: ROOT },
  );
  assert.equal(validFeature.ok, true, JSON.stringify(validFeature.errors));

  const missingAcceptance = validateTaskCard(
    {
      version: 1,
      task_id: "bad-no-check",
      type: "maintenance",
      goal: "Fix something without verification command",
      allowed_write_paths: ["apps/admin-web/src/views/"],
      acceptance_commands: [],
    },
    { repoDir: ROOT },
  );
  assert.equal(missingAcceptance.ok, false);
  assert.ok(missingAcceptance.errors.some((e) => e.startsWith("TASK_ACCEPTANCE_MISSING")));

  const protectedScope = validateTaskCard(
    {
      version: 1,
      task_id: "bad-scope-tamper",
      type: "maintenance",
      goal: "Try to edit risk map via task card",
      allowed_write_paths: [".agents/harness/risk-map.json"],
      acceptance_commands: [
        { label: "check", cmd: "node scripts/verify-test-guardrails.mjs", expect_exit: 0 },
      ],
    },
    { repoDir: ROOT },
  );
  assert.equal(protectedScope.ok, false);
  assert.ok(protectedScope.errors.some((e) => e.startsWith("TASK_SCOPE_FORBIDDEN")));

  const unlockedFeature = validateTaskCard(
    {
      version: 1,
      task_id: "bad-unlocked-feature",
      type: "locked_feature",
      goal: "Build feature without locked contracts",
      allowed_write_paths: ["apps/admin-web/src/views/"],
      locked_contracts: [],
      acceptance_commands: [
        { label: "check", cmd: "pnpm --filter @pcr/admin-web run test", expect_exit: 0 },
      ],
    },
    { repoDir: ROOT },
  );
  assert.equal(unlockedFeature.ok, false);
  assert.ok(unlockedFeature.errors.some((e) => e.startsWith("TASK_LOCKED_CONTRACTS_MISSING")));

  const unsafeCmd = validateTaskCard(
    {
      version: 1,
      task_id: "bad-unsafe-cmd",
      type: "maintenance",
      goal: "Bypass verification command",
      allowed_write_paths: ["apps/admin-web/src/views/"],
      acceptance_commands: [
        { label: "bypass", cmd: "pnpm vitest run --passWithNoTests", expect_exit: 0 },
      ],
    },
    { repoDir: ROOT },
  );
  assert.equal(unsafeCmd.ok, false);
  assert.ok(unsafeCmd.errors.some((e) => e.startsWith("TASK_ACCEPTANCE_FORBIDDEN")));

  // Skill short-name & plugin disambiguation validation inside validate-task-card
  const tmpSkillsRoot = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_batch2_skills_"));
  const skillSearchRoots = {
    workspaceDir: path.join(tmpSkillsRoot, "ws"),
    userAgentsDir: path.join(tmpSkillsRoot, "user"),
    geminiSkillsDir: path.join(tmpSkillsRoot, "global"),
    geminiPluginsDir: path.join(tmpSkillsRoot, "plugins"),
  };
  try {
    for (const rel of [
      "ws/worker-tdd-loop",
      "plugins/superpowers/skills/test-driven-development",
      "plugins/p1/skills/dup-skill",
      "plugins/p2/skills/dup-skill",
    ]) {
      fs.mkdirSync(path.join(tmpSkillsRoot, rel), { recursive: true });
      fs.writeFileSync(path.join(tmpSkillsRoot, rel, "SKILL.md"), "# skill\n", "utf8");
    }

    const validWithSkills = validateTaskCard(
      {
        version: 1,
        task_id: "good-with-skills",
        type: "maintenance",
        goal: "Run maintenance with validated skills",
        allowed_write_paths: ["apps/admin-web/src/views/"],
        skills: ["superpowers/test-driven-development", "worker-tdd-loop"],
        acceptance_commands: [
          { label: "check", cmd: "pnpm --filter @pcr/admin-web run test", expect_exit: 0 },
        ],
      },
      { repoDir: ROOT, skillSearchRoots },
    );
    assert.equal(validWithSkills.ok, true, JSON.stringify(validWithSkills.errors));

    const badMissingSkill = validateTaskCard(
      {
        version: 1,
        task_id: "bad-missing-skill",
        type: "maintenance",
        goal: "Reference a missing skill short name",
        allowed_write_paths: ["apps/admin-web/src/views/"],
        skills: ["no-such-skill"],
        acceptance_commands: [
          { label: "check", cmd: "pnpm --filter @pcr/admin-web run test", expect_exit: 0 },
        ],
      },
      { repoDir: ROOT, skillSearchRoots },
    );
    assert.equal(badMissingSkill.ok, false);
    assert.ok(badMissingSkill.errors.some((e) => e.startsWith("SKILL_NOT_FOUND")));

    const badAmbigSkill = validateTaskCard(
      {
        version: 1,
        task_id: "bad-ambig-skill",
        type: "maintenance",
        goal: "Reference ambiguous plugin skill",
        allowed_write_paths: ["apps/admin-web/src/views/"],
        skills: ["dup-skill"],
        acceptance_commands: [
          { label: "check", cmd: "pnpm --filter @pcr/admin-web run test", expect_exit: 0 },
        ],
      },
      { repoDir: ROOT, skillSearchRoots },
    );
    assert.equal(badAmbigSkill.ok, false);
    assert.ok(badAmbigSkill.errors.some((e) => e.startsWith("SKILL_AMBIGUOUS")));
  } finally {
    fs.rmSync(tmpSkillsRoot, { recursive: true, force: true });
  }
});
