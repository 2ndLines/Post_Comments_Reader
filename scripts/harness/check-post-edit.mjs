#!/usr/bin/env node
/**
 * Antigravity PostToolUse Lifecycle Hook.
 * Per platform specification, PostToolUse MUST output `{}` on stdout.
 * Performs fast single-file incremental redline check on the edited path without writing shared state files,
 * eliminating full-repo scan latency and multi-worktree file contention.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const SCRIPT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function resolveWorktreeRoot(startDir) {
  let curr = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(curr, '.git'))) {
      return curr;
    }
    const parent = path.dirname(curr);
    if (parent === curr) break;
    curr = parent;
  }
  return SCRIPT_REPO_ROOT;
}

let rawInput = '';
for await (const chunk of process.stdin) {
  rawInput += chunk;
}

try {
  const payload = rawInput.trim() ? JSON.parse(rawInput) : null;
  const targetRaw = payload?.toolCall?.args?.Path;
  if (targetRaw) {
    const worktreeRoot = resolveWorktreeRoot(payload?.cwd || SCRIPT_REPO_ROOT);
    const absPath = path.resolve(payload?.cwd || worktreeRoot, String(targetRaw));
    const relPath = path.relative(worktreeRoot, absPath).replace(/\\/g, '/');
    if (relPath && !relPath.startsWith('..') && fs.existsSync(absPath)) {
      const scannerPath = fs.existsSync(path.join(worktreeRoot, 'scripts/lint-redlines.mjs'))
        ? path.join(worktreeRoot, 'scripts/lint-redlines.mjs')
        : path.join(SCRIPT_REPO_ROOT, 'scripts/lint-redlines.mjs');
      spawnSync(process.execPath, [scannerPath, '--files', relPath], {
        cwd: worktreeRoot,
        encoding: 'utf8',
        timeout: 2500
      });
    }
  }
} catch {
  // Never fail PostToolUse transport contract
}

process.stdout.write('{}\n');
