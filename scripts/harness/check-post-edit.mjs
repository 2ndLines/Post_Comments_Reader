#!/usr/bin/env node
/**
 * Antigravity PostToolUse Lifecycle Hook.
 * Per platform specification, PostToolUse MUST output `{}` on stdout.
 * Runs fast background redline audit and records any warning snapshot to .agents/.last_post_check.json.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

// Consume stdin cleanly
for await (const _chunk of process.stdin) {
  // drained
}

try {
  const res = spawnSync(process.execPath, [path.join(REPO_ROOT, 'scripts/lint-redlines.mjs')], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    timeout: 4000
  });
  const reportPath = path.join(REPO_ROOT, '.agents/.last_post_check.json');
  if (res.status !== 0) {
    fs.writeFileSync(
      reportPath,
      JSON.stringify({ ok: false, timestamp: new Date().toISOString(), stderr: res.stderr }, null, 2)
    );
  } else if (fs.existsSync(reportPath)) {
    fs.unlinkSync(reportPath);
  }
} catch {
  // Never fail PostToolUse transport contract
}

process.stdout.write('{}\n');
