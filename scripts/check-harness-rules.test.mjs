import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runGuard(payload, extraEnv = {}) {
  const env = { ...process.env };
  delete env.PCR_ALLOW_REFEREE_EDIT;
  delete env.PCR_AGENT_ROLE;
  Object.assign(env, extraEnv);

  const res = spawnSync(process.execPath, [path.join(ROOT, 'scripts/harness/guard-pre-tool.mjs')], {
    cwd: ROOT,
    input: JSON.stringify(payload),
    encoding: 'utf8',
    env
  });
  assert.equal(res.status, 0, `guard-pre-tool exited ${res.status}: ${res.stderr}`);
  return JSON.parse(res.stdout.trim());
}

test('guard-pre-tool allows safe diagnostics, commit messages, and non-shell heredocs', () => {
  assert.equal(
    runGuard({
      toolCall: {
        name: 'run_command',
        args: { CommandLine: `python3 -c 'print("status: PCR_ALLOW_REFEREE_EDIT=1")'` }
      }
    }).decision,
    'allow'
  );

  assert.equal(
    runGuard({
      toolCall: {
        name: 'run_command',
        args: { CommandLine: 'git commit -m "chore(harness): forbid --no-verify bypass in hooks"' }
      }
    }).decision,
    'allow'
  );

  assert.equal(
    runGuard({
      toolCall: {
        name: 'run_command',
        args: {
          CommandLine: 'python3 - << \'EOF\'\npayload = "git commit --no-verify"\nprint(payload)\nEOF'
        }
      }
    }).decision,
    'allow'
  );
});

test('guard-pre-tool blocks hook bypasses, self-granted referee overrides, and force pushes', () => {
  const blockedCommands = [
    'git commit --no-verify -m "skip"',
    'git -C /tmp commit -n -m "short flag skip"',
    'cd apps/server && git push --force origin main',
    'sh -c "git commit --no-verify -m x"',
    'bash << EOF\ngit commit --no-verify -m x\nEOF',
    'PCR_ALLOW_REFEREE_EDIT=1 node scripts/foo.mjs',
    'export PCR_ALLOW_REFEREE_EDIT=1 && node scripts/foo.mjs',
    'sh -c "PCR_ALLOW_REFEREE_EDIT=1 node scripts/foo.mjs"',
    'pnpm vitest run --passWithNoTests'
  ];

  for (const cmd of blockedCommands) {
    const out = runGuard({ toolCall: { name: 'run_command', args: { CommandLine: cmd } } });
    assert.equal(out.decision, 'deny', `Expected command to be denied: ${cmd}`);
  }
});

test('guard-pre-tool enforces referee lock, worktree role scopes, and pre-write architecture redlines', () => {
  assert.equal(
    runGuard({
      toolCall: {
        name: 'edit_file',
        args: { Path: path.join(ROOT, 'contracts/domain_enums.schema.json'), Replacement: '{}' }
      }
    }).decision,
    'deny'
  );

  assert.equal(
    runGuard({
      toolCall: {
        name: 'edit_file',
        args: { Path: path.join(ROOT, 'scripts/harness/run-gate.mjs'), Replacement: '//' }
      }
    }).decision,
    'deny'
  );

  const tmpWt = fs.mkdtempSync(path.join(os.tmpdir(), 'pcr_wt_test_'));
  try {
    fs.writeFileSync(path.join(tmpWt, '.git'), 'gitdir: /fake/.git/worktrees/server\n');
    fs.writeFileSync(path.join(tmpWt, '.swarm_role'), 'server\n');

    assert.equal(
      runGuard({
        cwd: tmpWt,
        toolCall: {
          name: 'write_file',
          args: { Path: path.join(tmpWt, 'apps/server/src/ok.ts'), Content: 'export const timeoutMs = 50;\n' }
        }
      }).decision,
      'allow'
    );

    assert.equal(
      runGuard({
        cwd: tmpWt,
        toolCall: {
          name: 'write_file',
          args: { Path: path.join(tmpWt, 'ios/App/Forbidden.swift'), Content: 'struct X {}\n' }
        }
      }).decision,
      'deny'
    );

    assert.equal(
      runGuard({
        cwd: tmpWt,
        toolCall: {
          name: 'write_file',
          args: {
            Path: path.join(tmpWt, 'apps/server/src/modules/tts-substrate/leak.ts'),
            Content: 'export const userId = "u_1";\n'
          }
        }
      }).decision,
      'deny'
    );

    assert.equal(
      runGuard({
        cwd: tmpWt,
        toolCall: {
          name: 'write_file',
          args: {
            Path: path.join(tmpWt, 'apps/server/src/entry/bff.ts'),
            Content: 'app.get("/v2/ops/users", handler);\n'
          }
        }
      }).decision,
      'deny'
    );
  } finally {
    fs.rmSync(tmpWt, { recursive: true, force: true });
  }
});

test('check-post-edit meets `{}` stdout contract with zero shared state files', () => {
  const res = spawnSync(process.execPath, [path.join(ROOT, 'scripts/harness/check-post-edit.mjs')], {
    cwd: ROOT,
    input: JSON.stringify({
      cwd: ROOT,
      toolCall: { name: 'edit_file', args: { Path: path.join(ROOT, 'apps/server/src/entry/bff.ts') } }
    }),
    encoding: 'utf8'
  });
  assert.equal(res.status, 0);
  assert.equal(res.stdout, '{}\n');
  assert.equal(fs.existsSync(path.join(ROOT, '.agents/.last_post_check.json')), false);
});

test('run-gate incremental router maps converged monorepo paths without false full-stack escalation', () => {
  const cases = [
    ['scripts/harness/run-gate.mjs', ['redlines', 'monorepo-deps']],
    ['Makefile', ['redlines', 'monorepo-deps']],
    ['apps/server/src/entry/admin-api.ts', ['redlines', 'server']],
    ['apps/admin-web/src/App.tsx', ['redlines', 'admin-web-v2']],
    ['apps/testbench/runner/src/main.ts', ['redlines', 'testbench']],
    ['packages/ui/src/index.ts', ['redlines', 'packages', 'admin-web-v2', 'testbench']],
    [
      'packages/canonical-spec/vectors/golden-vectors.json',
      ['redlines', 'monorepo-deps', 'packages', 'server', 'ios']
    ],
    ['ios/App/Features/Home/HomeView.swift', ['redlines', 'ios']]
  ];

  for (const [filesArg, expectedSuites] of cases) {
    const res = spawnSync(
      process.execPath,
      ['scripts/harness/run-gate.mjs', '--suite', 'auto', '--files', filesArg, '--dry-run'],
      { cwd: ROOT, encoding: 'utf8' }
    );
    assert.equal(res.status, 0, `dry-run failed for ${filesArg}: ${res.stderr}`);
    const match = res.stdout.match(/suites=\[([^\]]*)\]/);
    assert.ok(match, `Missing suites=[...] output: ${res.stdout}`);
    const actual = match[1]
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    assert.deepEqual(actual, expectedSuites, `Mismatch for ${filesArg}`);
  }
});

test('task_manifest.json and AGENTS.md context pointers all resolve to existing files and valid suites', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, '.agents/specs/task_manifest.json'), 'utf8'));
  for (const [role, spec] of Object.entries(manifest.roles)) {
    for (const ro of spec.readonly_inputs ?? []) {
      assert.equal(fs.existsSync(path.join(ROOT, ro)), true, `Missing readonly_input "${ro}" in role "${role}"`);
    }
    const suites = [...(spec.verify_command ?? '').matchAll(/--suite\s+([a-z0-9-]+)/g)].map((m) => m[1]);
    for (const suiteName of suites) {
      const dr = spawnSync(process.execPath, ['scripts/harness/run-gate.mjs', '--suite', suiteName, '--dry-run'], {
        cwd: ROOT,
        encoding: 'utf8'
      });
      assert.equal(dr.status, 0, `Invalid suite "${suiteName}" in role "${role}"`);
    }
  }

  const requiredDocs = [
    'AGENTS.md',
    'apps/server/AGENTS.md',
    'apps/admin-web/AGENTS.md',
    'apps/testbench/AGENTS.md',
    'ios/AGENTS.md',
    'ios/ShareExtension/AGENTS.md',
    'eval/AGENTS.md',
    'packages/canonical-spec/SPEC.md',
    '.agents/specs/engineering_plan.md',
    '.agents/mistakes/MISTAKE_LEDGER.md',
    '.agents/skills/worker-tdd-loop/SKILL.md',
    '.agents/skills/verifier-audit/SKILL.md'
  ];
  for (const rel of requiredDocs) {
    assert.equal(fs.existsSync(path.join(ROOT, rel)), true, `Missing rule doc: ${rel}`);
  }
});
