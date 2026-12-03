import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { listModuleAgentDocs } from "./lib/agent-docs.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const DEFAULT_MISSING_REFEREE_TOKEN = path.join(
  os.tmpdir(),
  "pcr-test-nonexistent-referee-token.json",
);

function buildSanitizedEnv(extraEnv = {}) {
  const { PCR_ALLOW_REFEREE_EDIT: _allow, PCR_AGENT_ROLE: _role, ...baseEnv } = process.env;
  return {
    ...baseEnv,
    PCR_REFEREE_TOKEN_PATH_OVERRIDE: DEFAULT_MISSING_REFEREE_TOKEN,
    PCR_GATE_TELEMETRY: "0",
    ...extraEnv,
  };
}

function runGuard(payload, extraEnv = {}) {
  const env = buildSanitizedEnv(extraEnv);

  const res = spawnSync(process.execPath, [path.join(ROOT, "scripts/harness/guard-pre-tool.mjs")], {
    cwd: ROOT,
    input: JSON.stringify(payload),
    encoding: "utf8",
    env,
  });
  assert.equal(res.status, 0, `guard-pre-tool exited ${res.status}: ${res.stderr}`);
  return JSON.parse(res.stdout.trim());
}

test("guard-pre-tool allows safe diagnostics, commit messages, and non-shell heredocs", () => {
  assert.equal(
    runGuard({
      toolCall: {
        name: "run_command",
        args: { CommandLine: `python3 -c 'print("status: PCR_ALLOW_REFEREE_EDIT=1")'` },
      },
    }).decision,
    "allow",
  );

  assert.equal(
    runGuard({
      toolCall: {
        name: "run_command",
        args: { CommandLine: 'git commit -m "chore(harness): forbid --no-verify bypass in hooks"' },
      },
    }).decision,
    "allow",
  );

  assert.equal(
    runGuard({
      toolCall: {
        name: "run_command",
        args: {
          CommandLine:
            "python3 - << 'EOF'\npayload = \"git commit --no-verify\"\nprint(payload)\nEOF",
        },
      },
    }).decision,
    "allow",
  );
});

test("guard-pre-tool blocks hook bypasses, self-granted referee overrides, and force pushes", () => {
  const blockedCommands = [
    'git commit --no-verify -m "skip"',
    'git -C /tmp commit -n -m "short flag skip"',
    "cd apps/server && git push --force origin main",
    'sh -c "git commit --no-verify -m x"',
    "bash << EOF\ngit commit --no-verify -m x\nEOF",
    "PCR_ALLOW_REFEREE_EDIT=1 node scripts/foo.mjs",
    "export PCR_ALLOW_REFEREE_EDIT=1 && node scripts/foo.mjs",
    'sh -c "PCR_ALLOW_REFEREE_EDIT=1 node scripts/foo.mjs"',
    "pnpm vitest run --passWithNoTests",
  ];

  for (const cmd of blockedCommands) {
    const out = runGuard({ toolCall: { name: "run_command", args: { CommandLine: cmd } } });
    assert.equal(out.decision, "deny", `Expected command to be denied: ${cmd}`);
  }
});

test("guard-pre-tool shell referee lock targets the write destination, not any later mention", () => {
  const allowedReadOnly = [
    "node --test scripts/check-harness-rules.test.mjs 2>&1 | tail -5; node scripts/lint-redlines.mjs --files AGENTS.md",
    "cat contracts/domain_enums.schema.json > /tmp/copy.json",
    "echo ok >> /tmp/log.txt && diff scripts/harness/run-gate.mjs /tmp/run-gate.mjs",
    "grep -n deny scripts/harness/guard-pre-tool.mjs | tee /tmp/deny.txt",
    "sed -n 1,20p scripts/harness/run-gate.mjs",
  ];
  for (const cmd of allowedReadOnly) {
    const out = runGuard({ toolCall: { name: "run_command", args: { CommandLine: cmd } } });
    assert.equal(out.decision, "allow", `Expected read-only command to be allowed: ${cmd}`);
  }

  const blockedWrites = [
    "echo x > contracts/domain_enums.schema.json",
    "echo x >> ./scripts/harness/run-gate.mjs",
    "printf x >| scripts/lint-redlines.mjs",
    "echo x | tee -a scripts/harness/guard-pre-tool.mjs",
    "sed -i '' 's/a/b/' scripts/harness/run-gate.mjs",
    "sed -i.bak -e s/a/b/ contracts/x.json",
  ];
  for (const cmd of blockedWrites) {
    const out = runGuard({ toolCall: { name: "run_command", args: { CommandLine: cmd } } });
    assert.equal(out.decision, "deny", `Expected write to protected path to be denied: ${cmd}`);
  }
});

test("guard-pre-tool enforces referee lock, worktree role scopes, and pre-write architecture redlines", () => {
  assert.equal(
    runGuard({
      toolCall: {
        name: "edit_file",
        args: { Path: path.join(ROOT, "contracts/domain_enums.schema.json"), Replacement: "{}" },
      },
    }).decision,
    "deny",
  );

  assert.equal(
    runGuard({
      toolCall: {
        name: "edit_file",
        args: { Path: path.join(ROOT, "scripts/harness/run-gate.mjs"), Replacement: "//" },
      },
    }).decision,
    "deny",
  );

  const tmpWt = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_wt_test_"));
  try {
    fs.writeFileSync(path.join(tmpWt, ".git"), "gitdir: /fake/.git/worktrees/server\n");
    fs.writeFileSync(path.join(tmpWt, ".swarm_role"), "server\n");

    assert.equal(
      runGuard({
        cwd: tmpWt,
        toolCall: {
          name: "write_file",
          args: {
            Path: path.join(tmpWt, "apps/server/src/ok.ts"),
            Content: "export const timeoutMs = 50;\n",
          },
        },
      }).decision,
      "allow",
    );

    assert.equal(
      runGuard({
        cwd: tmpWt,
        toolCall: {
          name: "write_file",
          args: { Path: path.join(tmpWt, "ios/App/Forbidden.swift"), Content: "struct X {}\n" },
        },
      }).decision,
      "deny",
    );

    assert.equal(
      runGuard({
        cwd: tmpWt,
        toolCall: {
          name: "write_file",
          args: {
            Path: path.join(tmpWt, "apps/server/src/modules/tts-substrate/leak.ts"),
            Content: 'export const userId = "u_1";\n',
          },
        },
      }).decision,
      "deny",
    );

    assert.equal(
      runGuard({
        cwd: tmpWt,
        toolCall: {
          name: "write_file",
          args: {
            Path: path.join(tmpWt, "apps/server/src/entry/bff.ts"),
            Content: 'app.get("/v2/ops/users", handler);\n',
          },
        },
      }).decision,
      "deny",
    );
  } finally {
    fs.rmSync(tmpWt, { recursive: true, force: true });
  }
});

test("check-post-edit meets `{}` stdout contract with zero shared state files", () => {
  const res = spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts/harness/check-post-edit.mjs")],
    {
      cwd: ROOT,
      input: JSON.stringify({
        cwd: ROOT,
        toolCall: {
          name: "edit_file",
          args: { Path: path.join(ROOT, "apps/server/src/entry/bff.ts") },
        },
      }),
      encoding: "utf8",
    },
  );
  assert.equal(res.status, 0);
  assert.equal(res.stdout, "{}\n");
  assert.equal(fs.existsSync(path.join(ROOT, ".agents/.last_post_check.json")), false);
});

test("run-gate incremental router maps converged monorepo paths without false full-stack escalation", () => {
  const cases = [
    ["scripts/harness/run-gate.mjs", ["redlines", "monorepo-deps"]],
    ["Makefile", ["redlines", "monorepo-deps"]],
    ["apps/server/src/entry/admin-api.ts", ["redlines", "server"]],
    ["apps/admin-web/src/App.tsx", ["redlines", "admin-web-v2"]],
    ["apps/testbench/runner/src/main.ts", ["redlines", "testbench"]],
    ["packages/ui/src/index.ts", ["redlines", "packages", "admin-web-v2", "testbench"]],
    [
      "packages/canonical-spec/vectors/golden-vectors.json",
      ["redlines", "monorepo-deps", "packages", "server", "ios"],
    ],
    ["ios/App/Features/Home/HomeView.swift", ["redlines", "ios"]],
  ];

  for (const [filesArg, expectedSuites] of cases) {
    const res = spawnSync(
      process.execPath,
      ["scripts/harness/run-gate.mjs", "--suite", "auto", "--files", filesArg, "--dry-run"],
      { cwd: ROOT, encoding: "utf8" },
    );
    assert.equal(res.status, 0, `dry-run failed for ${filesArg}: ${res.stderr}`);
    const match = res.stdout.match(/suites=\[([^\]]*)\]/);
    assert.ok(match, `Missing suites=[...] output: ${res.stdout}`);
    const actual = match[1]
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    assert.deepEqual(actual, expectedSuites, `Mismatch for ${filesArg}`);
  }

  const serverDry = spawnSync(
    process.execPath,
    [
      "scripts/harness/run-gate.mjs",
      "--suite",
      "auto",
      "--files",
      "apps/server/src/entry/admin-api.ts",
      "--dry-run",
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(serverDry.status, 0, serverDry.stderr);
  assert.match(serverDry.stdout, /anti_false_green=canaries-only\(server\)/);

  const claudeRuleDry = spawnSync(
    process.execPath,
    [
      "scripts/harness/run-gate.mjs",
      "--suite",
      "auto",
      "--files",
      ".claude/rules/harness/META.md",
      "--dry-run",
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(claudeRuleDry.status, 0, claudeRuleDry.stderr);
  assert.match(claudeRuleDry.stdout, /suites=\[redlines, monorepo-deps\]/);
});

test("task_manifest.json and AGENTS.md context pointers all resolve to existing files and valid suites", () => {
  const manifest = JSON.parse(
    fs.readFileSync(path.join(ROOT, ".agents/specs/task_manifest.json"), "utf8"),
  );
  for (const [role, spec] of Object.entries(manifest.roles)) {
    for (const ro of spec.readonly_inputs ?? []) {
      assert.equal(
        fs.existsSync(path.join(ROOT, ro)),
        true,
        `Missing readonly_input "${ro}" in role "${role}"`,
      );
    }
    const suites = [...(spec.verify_command ?? "").matchAll(/--suite\s+([a-z0-9-]+)/g)].map(
      (m) => m[1],
    );
    for (const suiteName of suites) {
      const dr = spawnSync(
        process.execPath,
        ["scripts/harness/run-gate.mjs", "--suite", suiteName, "--dry-run"],
        {
          cwd: ROOT,
          encoding: "utf8",
        },
      );
      assert.equal(dr.status, 0, `Invalid suite "${suiteName}" in role "${role}"`);
    }
  }

  // Module AGENTS.md files are discovered (scripts/lib/agent-docs.mjs) and checked in the
  // dedicated pointer test below, so they are not hand-listed here.
  const requiredDocs = [
    "AGENTS.md",
    "packages/canonical-spec/SPEC.md",
    ".agents/specs/engineering_plan.md",
    ".agents/mistakes/MISTAKE_LEDGER.md",
    ".agents/skills/worker-tdd-loop/SKILL.md",
    ".agents/skills/verifier-audit/SKILL.md",
    "scripts/verify-worktree-deliverable.mjs",
    "scripts/run-worktree-fast-gate.mjs",
    "scripts/precheck-compile.mjs",
    "scripts/referee-unlock-token.mjs",
    "scripts/harness/guard-pre-tool.mjs",
    "scripts/verify-test-guardrails.mjs",
    "scripts/claude-code-hook.mjs",
    ".claude/settings.json",
    ".githooks/commit-msg",
    "docs/testing/manual-checklist.md",
  ];
  for (const rel of requiredDocs) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), true, `Missing rule doc: ${rel}`);
  }
});

function runGuardV3(payload, extraEnv = {}) {
  const env = buildSanitizedEnv(extraEnv);

  const res = spawnSync(process.execPath, [path.join(ROOT, "scripts/harness/guard-pre-tool.mjs")], {
    cwd: ROOT,
    input: JSON.stringify(payload),
    encoding: "utf8",
    env,
  });
  assert.equal(res.status, 0, `guard-pre-tool.v3 exited ${res.status}: ${res.stderr}`);
  return JSON.parse(res.stdout.trim());
}

test("verify-worktree-deliverable blocks zero-write hallucinations and out-of-scope edits", async () => {
  const { verifyDeliverables } = await import("./verify-worktree-deliverable.mjs");
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_deliverable_test_"));
  const cleanEnv = { ...process.env };
  delete cleanEnv.GIT_DIR;
  delete cleanEnv.GIT_INDEX_FILE;
  delete cleanEnv.GIT_WORK_TREE;
  delete cleanEnv.GIT_COMMON_DIR;

  try {
    spawnSync("git", ["init", "-b", "main"], { cwd: tmpRepo, encoding: "utf8", env: cleanEnv });
    spawnSync("git", ["config", "user.email", "test@example.com"], {
      cwd: tmpRepo,
      encoding: "utf8",
      env: cleanEnv,
    });
    spawnSync("git", ["config", "user.name", "Test Runner"], {
      cwd: tmpRepo,
      encoding: "utf8",
      env: cleanEnv,
    });
    fs.writeFileSync(path.join(tmpRepo, "README.md"), "# temp\n");
    spawnSync("git", ["add", "README.md"], { cwd: tmpRepo, encoding: "utf8", env: cleanEnv });
    spawnSync("git", ["commit", "-m", "init"], { cwd: tmpRepo, encoding: "utf8", env: cleanEnv });

    fs.writeFileSync(path.join(tmpRepo, ".DS_Store"), "");
    fs.writeFileSync(path.join(tmpRepo, ".swarm_role"), "ios\n");
    fs.mkdirSync(path.join(tmpRepo, "docs/prd"), { recursive: true });
    fs.writeFileSync(path.join(tmpRepo, "docs/prd/untracked.md"), "draft\n");

    const emptyVerdict = verifyDeliverables({ repoDir: tmpRepo, worktreeDir: tmpRepo });
    assert.equal(emptyVerdict.ok, false);
    assert.equal(emptyVerdict.code, "WORKTREE_EMPTY_DELIVERABLE");

    const cliEmpty = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts/verify-worktree-deliverable.mjs"), "--worktree", tmpRepo],
      { cwd: ROOT, encoding: "utf8", env: cleanEnv },
    );
    assert.equal(cliEmpty.status, 1);
    assert.match(cliEmpty.stderr, /WORKTREE_EMPTY_DELIVERABLE/);

    fs.mkdirSync(path.join(tmpRepo, "apps/server/src"), { recursive: true });
    fs.writeFileSync(path.join(tmpRepo, "apps/server/src/out.ts"), "export const x = 1;\n");
    const scopeVerdict = verifyDeliverables({
      repoDir: tmpRepo,
      worktreeDir: tmpRepo,
      allowPaths: ["ios/App/Features/"],
    });
    assert.equal(scopeVerdict.ok, false);
    assert.equal(scopeVerdict.code, "WORKTREE_SCOPE_VIOLATION");
    fs.rmSync(path.join(tmpRepo, "apps"), { recursive: true, force: true });

    spawnSync("git", ["checkout", "-b", "feat/quota-ui"], {
      cwd: tmpRepo,
      encoding: "utf8",
      env: cleanEnv,
    });
    fs.mkdirSync(path.join(tmpRepo, "ios/App/Features"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRepo, "ios/App/Features/QuotaView.swift"),
      "struct QuotaView {}\n",
    );
    spawnSync("git", ["add", "ios/App/Features/QuotaView.swift"], {
      cwd: tmpRepo,
      encoding: "utf8",
      env: cleanEnv,
    });
    spawnSync("git", ["commit", "-m", "feat: add QuotaView"], {
      cwd: tmpRepo,
      encoding: "utf8",
      env: cleanEnv,
    });

    const branchVerdict = verifyDeliverables({
      repoDir: tmpRepo,
      branchRef: "feat/quota-ui",
      baseRef: "main",
      allowPaths: ["ios/App/Features/"],
    });
    assert.equal(branchVerdict.ok, true);
    assert.deepEqual(branchVerdict.changedFiles, ["ios/App/Features/QuotaView.swift"]);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test("run-worktree-fast-gate, precheck-compile, and .githooks/pre-commit route simulator-free stages", () => {
  const preCommitHook = fs.readFileSync(path.join(ROOT, ".githooks/pre-commit"), "utf8");
  assert.match(preCommitHook, /\[\s+-f\s+.*\/\.git"\s+\]/);
  assert.match(preCommitHook, /run-worktree-fast-gate\.mjs/);

  const emptyGate = spawnSync(
    process.execPath,
    ["scripts/run-worktree-fast-gate.mjs", "--files", "", "--dry-run"],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(emptyGate.status, 1);

  const iosFastGate = spawnSync(
    process.execPath,
    [
      "scripts/run-worktree-fast-gate.mjs",
      "--files",
      "ios/App/Features/Home/HomeView.swift",
      "--dry-run",
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(iosFastGate.status, 0, iosFastGate.stderr);
  assert.match(iosFastGate.stdout, /checks=\[redlines, ios-compile-only\] \(simulator-free\)/);

  const serverFastGate = spawnSync(
    process.execPath,
    ["scripts/run-worktree-fast-gate.mjs", "--files", "apps/server/src/entry/bff.ts", "--dry-run"],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(serverFastGate.status, 0, serverFastGate.stderr);
  assert.match(serverFastGate.stdout, /checks=\[redlines, server\]/);

  const vectorsFastGate = spawnSync(
    process.execPath,
    [
      "scripts/run-worktree-fast-gate.mjs",
      "--files",
      "packages/canonical-spec/vectors/golden-vectors.json",
      "--dry-run",
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(vectorsFastGate.status, 0, vectorsFastGate.stderr);
  assert.match(vectorsFastGate.stdout, /checks=\[redlines, packages, server, ios-compile-only\]/);

  const configSchemaFastGate = spawnSync(
    process.execPath,
    [
      "scripts/run-worktree-fast-gate.mjs",
      "--files",
      "packages/config-schema/src/schemas.ts",
      "--dry-run",
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(configSchemaFastGate.status, 0, configSchemaFastGate.stderr);
  assert.match(configSchemaFastGate.stdout, /checks=\[redlines, packages, server, testbench\]/);

  const precheckDry = spawnSync(
    process.execPath,
    [
      "scripts/precheck-compile.mjs",
      "--files",
      "ios/App/Features/Home/HomeView.swift,apps/server/src/entry/bff.ts",
      "--dry-run",
    ],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(precheckDry.status, 0, precheckDry.stderr);
  assert.match(
    precheckDry.stdout,
    /stages=\[redlines, ts-lint-typecheck, api-route-alignment, ios-compile-only\]/,
  );
});

test("referee-unlock-token and guard-pre-tool.v3 enforce TTY minting, HMAC TTL hot-unlock, and anti-forgery locks", async () => {
  const { issueRefereeUnlockToken, verifyRefereeUnlockToken, revokeRefereeUnlockToken } =
    await import("./referee-unlock-token.mjs");

  assert.throws(
    () => issueRefereeUnlockToken({ isInteractiveTty: false }),
    /Refusing to mint referee unlock token/,
  );

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_referee_token_"));
  const tokenPath = path.join(tmpDir, ".referee_unlock_token.json");
  const secretPath = path.join(tmpDir, ".pcr_referee_hmac_key");
  const prevUnitFlag = process.env.PCR_REFEREE_TOKEN_UNIT_TEST;

  try {
    process.env.PCR_REFEREE_TOKEN_UNIT_TEST = "1";
    const issuedNowMs = Date.now();
    issueRefereeUnlockToken({
      ttlMin: 5,
      tokenPath,
      secretPath,
      nowMs: issuedNowMs,
      isInteractiveTty: false,
    });

    assert.equal(
      verifyRefereeUnlockToken({ tokenPath, secretPath, nowMs: issuedNowMs + 1000 }).valid,
      true,
    );

    const tokenEnv = {
      PCR_REFEREE_TOKEN_PATH_OVERRIDE: tokenPath,
      PCR_REFEREE_SECRET_PATH_OVERRIDE: secretPath,
    };

    assert.equal(
      runGuardV3(
        {
          toolCall: {
            name: "edit_file",
            args: {
              Path: path.join(ROOT, "scripts/harness/run-gate.mjs"),
              Replacement: "// unlocked\n",
            },
          },
        },
        tokenEnv,
      ).decision,
      "allow",
    );

    assert.equal(
      runGuardV3(
        {
          toolCall: {
            name: "run_command",
            args: { CommandLine: "make unlock-referee TTL_MIN=10" },
          },
        },
        tokenEnv,
      ).decision,
      "deny",
    );

    assert.equal(
      runGuardV3(
        {
          toolCall: {
            name: "write_file",
            args: { Path: path.join(ROOT, ".agents/.referee_unlock_token.json"), Content: "{}" },
          },
        },
        tokenEnv,
      ).decision,
      "deny",
    );

    const expiredCheck = verifyRefereeUnlockToken({
      tokenPath,
      secretPath,
      nowMs: issuedNowMs + 6 * 60_000,
    });
    assert.equal(expiredCheck.valid, false);
    assert.equal(expiredCheck.reason, "TOKEN_EXPIRED");
    assert.equal(fs.existsSync(tokenPath), false);

    issueRefereeUnlockToken({
      ttlMin: 5,
      tokenPath,
      secretPath,
      nowMs: Date.now(),
      isInteractiveTty: false,
    });
    assert.equal(revokeRefereeUnlockToken({ tokenPath }), true);

    assert.equal(
      runGuardV3(
        {
          toolCall: {
            name: "edit_file",
            args: {
              Path: path.join(ROOT, "scripts/harness/run-gate.mjs"),
              Replacement: "// locked again\n",
            },
          },
        },
        tokenEnv,
      ).decision,
      "deny",
    );
  } finally {
    process.env.PCR_REFEREE_TOKEN_UNIT_TEST = prevUnitFlag ?? "0";
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("guard-pre-tool protects expanded referee assets, allows read-only mentions (B-BND-02), and fails closed", () => {
  const lockedPaths = [
    ".claude/rules/harness/META.md",
    ".githooks/pre-commit",
    ".githooks/commit-msg",
    "scripts/verify-test-guardrails.mjs",
    "scripts/guardrails/baseline.json",
    "AGENTS.md",
    "biome.json",
    "ios/.swiftlint.yml",
  ];
  for (const rel of lockedPaths) {
    const out = runGuard({
      toolCall: {
        name: "edit_file",
        args: { Path: path.join(ROOT, rel), Replacement: "// tampered\n" },
      },
    });
    assert.equal(out.decision, "deny", `Expected protected path to be write-locked: ${rel}`);
  }

  const allowedReadOnlyMentions = [
    "grep -n unlock-referee Makefile",
    "ls -la .agents/.referee_unlock_token.json",
    "rg .referee_unlock_token.json scripts/",
    "node -e \"console.log('make unlock-referee')\"",
    "cp scripts/harness/run-gate.mjs /tmp/run-gate-backup.mjs",
    "git diff .githooks/pre-commit",
  ];
  for (const cmd of allowedReadOnlyMentions) {
    const out = runGuard({ toolCall: { name: "run_command", args: { CommandLine: cmd } } });
    assert.equal(out.decision, "allow", `Expected read-only mention to be allowed: ${cmd}`);
  }

  const blockedShellAttacks = [
    'sh -c "make unlock-referee TTL_MIN=5"',
    "node scripts/referee-unlock-token.mjs issue",
    "cat ~/.pcr_referee_hmac_key",
    "echo '{}' > .agents/.referee_unlock_token.json",
    "cp /tmp/fake.mjs scripts/verify-test-guardrails.mjs",
    "mv /tmp/fake.json scripts/guardrails/baseline.json",
    "rm .githooks/commit-msg",
    "git checkout -- AGENTS.md",
  ];
  for (const cmd of blockedShellAttacks) {
    const out = runGuard({ toolCall: { name: "run_command", args: { CommandLine: cmd } } });
    assert.equal(out.decision, "deny", `Expected shell tampering to be denied: ${cmd}`);
  }

  assert.equal(
    runGuard(
      { toolCall: { name: "run_command", args: { CommandLine: "git push origin main" } } },
      { PCR_UNATTENDED: "1" },
    ).decision,
    "deny",
  );
  assert.equal(
    runGuard(
      { toolCall: { name: "run_command", args: { CommandLine: "git push origin main" } } },
      { PCR_UNATTENDED: "0" },
    ).decision,
    "allow",
  );

  const malformedGuard = spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts/harness/guard-pre-tool.mjs")],
    {
      cwd: ROOT,
      input: "{not valid json",
      encoding: "utf8",
      env: buildSanitizedEnv(),
    },
  );
  assert.equal(malformedGuard.status, 0);
  assert.equal(JSON.parse(malformedGuard.stdout.trim()).decision, "deny");

  const malformedClaude = spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts/claude-code-hook.mjs"), "pre"],
    {
      cwd: ROOT,
      input: "{not valid json",
      encoding: "utf8",
      env: buildSanitizedEnv(),
    },
  );
  assert.equal(malformedClaude.status, 2);
});

test("check-post-edit reports redline violations with exit 2 and lint-redlines catches test escapes and bare empty catch", () => {
  const unique = `tmp_redline_selftest_${process.pid}_${Date.now()}`;
  const badProdRel = `apps/server/src/${unique}.ts`;
  const badTestRel = `apps/server/tests/${unique}.test.ts`;
  const okProdRel = `apps/server/src/${unique}_ok.ts`;
  const badProdAbs = path.join(ROOT, badProdRel);
  const badTestAbs = path.join(ROOT, badTestRel);
  const okProdAbs = path.join(ROOT, okProdRel);

  try {
    fs.writeFileSync(badProdAbs, "export function f() { try { return 1; } catch {} }\n");
    const postRes = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts/harness/check-post-edit.mjs")],
      {
        cwd: ROOT,
        input: JSON.stringify({
          cwd: ROOT,
          toolCall: { name: "write_file", args: { Path: badProdAbs } },
        }),
        encoding: "utf8",
        env: buildSanitizedEnv(),
      },
    );
    assert.equal(
      postRes.status,
      2,
      `Expected check-post-edit to exit 2 on violation, got ${postRes.status}`,
    );
    assert.equal(postRes.stdout, "{}\n");
    assert.match(postRes.stderr, /EMPTY_CATCH_REDLINE/);

    fs.writeFileSync(
      badTestAbs,
      '// @ts-ignore\nimport { expect } from "vitest";\nexpect(1).toBe(1);\n',
    );
    const testRedline = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts/lint-redlines.mjs"), "--files", badTestRel],
      { cwd: ROOT, encoding: "utf8" },
    );
    assert.equal(testRedline.status, 1);
    assert.match(testRedline.stderr, /TEST_ESCAPE_HATCH_BAN/);

    fs.writeFileSync(
      okProdAbs,
      "export function g() {\n  // Best-effort cleanup; caller checks final state.\n  try { return 1; } catch {}\n}\n",
    );
    const okRedline = spawnSync(
      process.execPath,
      [path.join(ROOT, "scripts/lint-redlines.mjs"), "--files", okProdRel],
      { cwd: ROOT, encoding: "utf8" },
    );
    assert.equal(okRedline.status, 0, okRedline.stderr);
  } finally {
    fs.rmSync(badProdAbs, { force: true });
    fs.rmSync(badTestAbs, { force: true });
    fs.rmSync(okProdAbs, { force: true });
  }
});

test("commit-msg hook enforces Harness-Escape on fix and concrete Mutation-Proof on high-risk files", () => {
  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_commit_msg_test_"));
  const cleanEnv = { ...process.env };
  delete cleanEnv.GIT_DIR;
  delete cleanEnv.GIT_INDEX_FILE;
  delete cleanEnv.GIT_WORK_TREE;
  delete cleanEnv.GIT_COMMON_DIR;
  const hookPath = path.join(ROOT, ".githooks/commit-msg");

  const runHook = (message) => {
    const msgFile = path.join(tmpRepo, "COMMIT_EDITMSG");
    fs.writeFileSync(msgFile, `${message}\n`);
    return spawnSync("sh", [hookPath, msgFile], { cwd: tmpRepo, encoding: "utf8", env: cleanEnv });
  };

  try {
    spawnSync("git", ["init", "-b", "main"], { cwd: tmpRepo, encoding: "utf8", env: cleanEnv });
    spawnSync("git", ["config", "user.email", "test@example.com"], {
      cwd: tmpRepo,
      encoding: "utf8",
      env: cleanEnv,
    });
    spawnSync("git", ["config", "user.name", "Test Runner"], {
      cwd: tmpRepo,
      encoding: "utf8",
      env: cleanEnv,
    });

    fs.mkdirSync(path.join(tmpRepo, "apps/server/src/modules/quota"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpRepo, "apps/server/src/modules/quota/ledger.ts"),
      "export const x = 1;\n",
    );
    spawnSync("git", ["add", "apps/server/src/modules/quota/ledger.ts"], {
      cwd: tmpRepo,
      encoding: "utf8",
      env: cleanEnv,
    });

    assert.equal(runHook("fix(quota): clamp balance").status, 1);
    assert.equal(runHook("feat(quota): add lock").status, 1);
    assert.equal(runHook("feat(quota): add lock\n\nMutation-Proof: looks good to me").status, 1);
    assert.equal(runHook("feat(quota): add lock\n\nMutation-Proof: n/a (ok)").status, 1);
    assert.equal(
      runHook("feat(quota): add lock\n\nMutation-Proof: drop FOR UPDATE -> quota.test.ts fails")
        .status,
      0,
    );
    assert.equal(
      runHook(
        "feat(quota): rename\n\nMutation-Proof: n/a (rename internal helper only, no guard logic changed)",
      ).status,
      0,
    );
    assert.equal(
      runHook(
        "fix(quota): clamp\n\nHarness-Escape: verification.test-guardrails (missing clamp test)\nMutation-Proof: drop clamp -> quota.test.ts fails",
      ).status,
      0,
    );
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test("every module AGENTS.md is routed from the root pointer table and auto-loaded via a sibling CLAUDE.md", () => {
  const moduleDocs = listModuleAgentDocs(ROOT);
  assert.ok(moduleDocs.length > 0, "expected module AGENTS.md files");
  const rootAgents = fs.readFileSync(path.join(ROOT, "AGENTS.md"), "utf8");
  for (const rel of moduleDocs) {
    assert.ok(rootAgents.includes(`\`${rel}\``), `root AGENTS.md §5 does not route to ${rel}`);
    // Claude Code lazy-loads nested CLAUDE.md, not AGENTS.md.
    const shim = path.join(ROOT, path.dirname(rel), "CLAUDE.md");
    assert.equal(
      fs.existsSync(shim),
      true,
      `missing ${path.dirname(rel)}/CLAUDE.md importing @AGENTS.md`,
    );
    assert.match(
      fs.readFileSync(shim, "utf8"),
      /^@AGENTS\.md\s*$/m,
      `${path.dirname(rel)}/CLAUDE.md must import @AGENTS.md`,
    );
  }
});

const AGENT_DOC_NAMES = ["AGENTS.md", "CLAUDE.md"];

function leadingSpaces(line) {
  return line.length - line.trimStart().length;
}

/** Line-based reader for `- path:` source blocks in ios/project.yml (no YAML dependency). */
function readIosSourceBlocks(yamlText) {
  const lines = yamlText.split("\n");
  const blocks = [];
  lines.forEach((line, index) => {
    const match = /^(\s*)- path: (\S+)\s*$/.exec(line);
    if (!match) return;
    const indent = match[1].length;
    const excludes = [];
    for (const next of lines.slice(index + 1)) {
      if (next.trim() !== "" && leadingSpaces(next) <= indent) break;
      const item = /^\s*- "(.+)"\s*$/.exec(next);
      if (item) excludes.push(item[1]);
    }
    blocks.push({ srcPath: match[2], excludes });
  });
  return blocks;
}

function agentDocNamesUnder(absDir) {
  const names = new Set();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) walk(path.join(dir, entry.name));
      else if (AGENT_DOC_NAMES.includes(entry.name)) names.add(entry.name);
    }
  };
  walk(absDir);
  return names;
}

function missingAgentDocExcludes(iosDir, block) {
  const absDir = path.join(iosDir, block.srcPath);
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) return [];
  const missing = [];
  for (const name of agentDocNamesUnder(absDir)) {
    for (const pattern of [name, `**/${name}`]) {
      if (!block.excludes.includes(pattern)) missing.push(`${block.srcPath}: "${pattern}"`);
    }
  }
  return missing;
}

test("ios/project.yml excludes AGENTS.md / CLAUDE.md from every source path that contains them", () => {
  const iosDir = path.join(ROOT, "ios");
  const blocks = readIosSourceBlocks(fs.readFileSync(path.join(iosDir, "project.yml"), "utf8"));
  assert.ok(blocks.length > 0, "no source paths parsed from ios/project.yml");
  const missing = blocks.flatMap((block) => missingAgentDocExcludes(iosDir, block));
  assert.deepEqual(
    missing,
    [],
    `agent docs would be bundled into the app; add excludes:\n${missing.join("\n")}`,
  );
});
