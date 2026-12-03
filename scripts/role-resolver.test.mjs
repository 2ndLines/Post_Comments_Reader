import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  assertEffortMeetsRoleFloor,
  discoverMatchedModuleDocs,
  inferRoleForPaths,
  loadBaseRoles,
  pathMatchesPrefix,
  resolveExtendedRole,
  synthesizeTaskRole,
  validateRoleConfigStructure,
} from "./lib/role-resolver.mjs";
import { stageTaskRoleConfig } from "./lib/unattended-progress.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const GUARD_SCRIPT = path.join(ROOT, "scripts/harness/guard-pre-tool.mjs");

function runGuardPayload(payload, envOverrides = {}) {
  const env = { ...process.env, PCR_GATE_TELEMETRY: "0", ...envOverrides };
  Reflect.deleteProperty(env, "PCR_ALLOW_REFEREE_EDIT");
  const res = spawnSync(process.execPath, [GUARD_SCRIPT], {
    cwd: ROOT,
    input: JSON.stringify(payload),
    encoding: "utf8",
    env,
  });
  assert.equal(res.status, 0, res.stderr);
  return JSON.parse(res.stdout);
}

test("role.template.json and all *.base.json validate cleanly with disjoint specialist domains", () => {
  const template = JSON.parse(
    fs.readFileSync(path.join(ROOT, ".agents/harness/templates/role.template.json"), "utf8"),
  );
  assert.equal(validateRoleConfigStructure(template).ok, true);

  const baseRoles = loadBaseRoles(ROOT);
  assert.deepEqual([...baseRoles.keys()].sort(), ["architect", "ios", "server", "verifier", "web"]);

  const specialists = ["ios", "web", "server", "verifier"];
  for (let i = 0; i < specialists.length; i += 1) {
    for (let j = i + 1; j < specialists.length; j += 1) {
      const prefixesA = baseRoles.get(specialists[i]).boundaries.domain_allowed_prefixes;
      const prefixesB = baseRoles.get(specialists[j]).boundaries.domain_allowed_prefixes;
      for (const pa of prefixesA) {
        for (const pb of prefixesB) {
          assert.equal(
            pathMatchesPrefix(pa, pb) || pathMatchesPrefix(pb, pa),
            false,
            `Overlapping specialist prefixes: ${specialists[i]}(${pa}) vs ${specialists[j]}(${pb})`,
          );
        }
      }
    }
  }
});

test("resolveExtendedRole enforces additive safety, scope ceiling, and non-downgrading effort", () => {
  const extended = resolveExtendedRole(
    {
      extends: "web",
      role_id: "web",
      execution_policy: { max_concurrency: 1, min_effort_tier: "high" },
      boundaries: {
        allowed_write_paths: ["apps/testbench/web/src/", "apps/testbench/web/tests/"],
        readonly_inputs: ["apps/testbench/AGENTS.md"],
      },
      playbook: { required_docs: ["apps/testbench/AGENTS.md"] },
      acceptance: { verify_commands: ["pnpm --filter @pcr/testbench-web run test"] },
    },
    { repoDir: ROOT },
  );

  assert.equal(extended.execution_policy.max_concurrency, 1);
  assert.equal(extended.execution_policy.min_effort_tier, "high");
  assert.deepEqual(extended.boundaries.allowed_write_paths, [
    "apps/testbench/web/src/",
    "apps/testbench/web/tests/",
  ]);
  assert.ok(extended.playbook.required_docs.includes("AGENTS.md"));
  assert.ok(extended.playbook.required_docs.includes("apps/testbench/AGENTS.md"));
  assert.ok(extended.out_of_scope.length >= 2);

  // Reject write path outside base domain_allowed_prefixes
  assert.throws(
    () =>
      resolveExtendedRole(
        {
          extends: "web",
          boundaries: { allowed_write_paths: ["apps/server/src/"] },
        },
        { repoDir: ROOT },
      ),
    /ROLE_WRITE_SCOPE_EXCEEDS_BASE/,
  );

  // Reject effort downgrade below architect "high" floor
  assert.throws(
    () =>
      resolveExtendedRole(
        {
          extends: "architect",
          execution_policy: { min_effort_tier: "low" },
          boundaries: { allowed_write_paths: ["packages/contracts/src/"] },
        },
        { repoDir: ROOT },
      ),
    /ROLE_EFFORT_DOWNGRADE_FORBIDDEN/,
  );
});

test("inferRoleForPaths and synthesizeTaskRole route deterministically and prune unrelated docs", () => {
  assert.equal(inferRoleForPaths(["ios/ShareExtension/UI/"], { repoDir: ROOT }), "ios");
  assert.equal(inferRoleForPaths(["apps/testbench/web/src/"], { repoDir: ROOT }), "web");
  assert.equal(inferRoleForPaths(["apps/server/src/modules/"], { repoDir: ROOT }), "server");
  assert.equal(inferRoleForPaths(["eval/suites/"], { repoDir: ROOT }), "verifier");
  assert.equal(
    inferRoleForPaths(["packages/contracts/src/", "pnpm-lock.yaml"], { repoDir: ROOT }),
    "architect",
  );

  // Reject single card spanning multiple specialist domains without explicit architect role
  assert.throws(
    () => inferRoleForPaths(["ios/App/", "apps/server/src/"], { repoDir: ROOT }),
    /ROLE_CROSS_DOMAIN_PATHS/,
  );

  const tbDocs = discoverMatchedModuleDocs(ROOT, ["apps/testbench/web/src/"]);
  assert.ok(tbDocs.includes("apps/testbench/AGENTS.md"));
  assert.ok(!tbDocs.includes("apps/admin-web/AGENTS.md"));
  assert.ok(!tbDocs.includes("ios/AGENTS.md"));

  const synthesized = synthesizeTaskRole({
    card: {
      task_id: "tb-only",
      goal: "Adopt antd6 in testbench web",
      allowed_write_paths: ["apps/testbench/web/src/", "apps/testbench/web/tests/"],
      locked_contracts: ["docs/adr/0014-web-ui-antd.md"],
      acceptance_commands: [{ cmd: "pnpm --filter @pcr/testbench-web run test" }],
    },
    repoDir: ROOT,
    requestedEffort: "high",
  });
  assert.equal(synthesized.role_id, "web");
  assert.ok(synthesized.playbook.required_docs.includes("apps/testbench/AGENTS.md"));
  assert.ok(!synthesized.playbook.required_docs.includes("apps/admin-web/AGENTS.md"));
  assert.ok(
    synthesized.acceptance.verify_commands.includes(
      "node scripts/harness/run-gate.mjs --suite testbench",
    ),
  );
  assert.ok(
    !synthesized.acceptance.verify_commands.includes(
      "node scripts/harness/run-gate.mjs --suite admin-web-v2",
    ),
  );

  assert.throws(() => assertEffortMeetsRoleFloor("low", synthesized), /EFFORT_BELOW_ROLE_FLOOR/);
});

test("guard-pre-tool enforces per-task narrowed role.json write paths and blocks role self-tampering", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_task_role_guard_"));
  const wtDir = path.join(tmpDir, "wt");
  fs.mkdirSync(wtDir, { recursive: true });
  fs.writeFileSync(path.join(wtDir, ".git"), "gitdir: /fake/.git/worktrees/tb\n", "utf8");

  try {
    const cardPath = path.join(tmpDir, "tb-card.json");
    const reportPath = path.join(tmpDir, "agent-report.json");
    fs.writeFileSync(
      cardPath,
      JSON.stringify({
        task_id: "tb-narrow",
        goal: "Narrow web task",
        allowed_write_paths: ["apps/testbench/web/src/"],
        locked_contracts: [],
        acceptance_commands: [{ cmd: "echo ok" }],
      }),
      "utf8",
    );

    const staged = stageTaskRoleConfig({
      cardPath,
      repoRoot: ROOT,
      worktreeDir: wtDir,
      requestedEffort: "high",
    });
    assert.ok(staged);
    assert.equal(staged.roleId, "web");

    // Clean up main-repo staged test artifact after staging check
    fs.rmSync(path.join(ROOT, ".agents/harness/runs/tb-narrow"), { recursive: true, force: true });

    const guardEnv = {
      PCR_AGENT_ROLE: staged.roleId,
      PCR_TASK_ID: "tb-narrow",
      PCR_ROLE_CONFIG_PATH: staged.absRolePath,
      PCR_AGENT_REPORT_PATH: reportPath,
    };

    // Allowed: inside narrowed card path apps/testbench/web/src/
    assert.equal(
      runGuardPayload(
        {
          cwd: wtDir,
          toolCall: {
            name: "write_file",
            args: {
              Path: path.join(wtDir, "apps/testbench/web/src/Page.tsx"),
              Content: "export const Page = () => null;\n",
            },
          },
        },
        guardEnv,
      ).decision,
      "allow",
    );

    // Denied immediately: sibling web app apps/admin-web/src/ outside narrowed card paths
    const siblingDeny = runGuardPayload(
      {
        cwd: wtDir,
        toolCall: {
          name: "write_file",
          args: {
            Path: path.join(wtDir, "apps/admin-web/src/Leak.tsx"),
            Content: "export const Leak = () => null;\n",
          },
        },
      },
      guardEnv,
    );
    assert.equal(siblingDeny.decision, "deny");
    assert.match(siblingDeny.reason ?? "", /task_role/);

    // Allowed: writing PCR_AGENT_REPORT_PATH handoff output
    assert.equal(
      runGuardPayload(
        {
          cwd: wtDir,
          toolCall: {
            name: "write_file",
            args: { Path: reportPath, Content: "{}\n" },
          },
        },
        guardEnv,
      ).decision,
      "allow",
    );

    // Denied: tampering with active role.json to self-escalate write scope
    const tamperDeny = runGuardPayload(
      {
        cwd: wtDir,
        toolCall: {
          name: "write_file",
          args: { Path: staged.absRolePath, Content: "{}\n" },
        },
      },
      guardEnv,
    );
    assert.equal(tamperDeny.decision, "deny");
    assert.match(tamperDeny.reason ?? "", /Role Lock/);
  } finally {
    fs.rmSync(path.join(ROOT, ".agents/harness/runs/tb-narrow"), { recursive: true, force: true });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
