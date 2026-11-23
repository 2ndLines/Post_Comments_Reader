#!/usr/bin/env node
/**
 * Antigravity PreToolUse Lifecycle Guard (SDD v2.6 / Master Plan v1.3).
 * Enforces:
 * 1. Role-based write-path whitelists when .swarm_role or PCR_AGENT_ROLE is set;
 * 2. Pre-write content redlines (blocking ShareExtension WebKit/SQLite imports & OCR modules before disk write);
 * 3. Dangerous shell command blocks (--no-verify, git push --force, deleting frozen contracts).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function emit(decision, reason) {
  const out = reason ? { decision, reason } : { decision };
  process.stdout.write(JSON.stringify(out) + '\n');
  process.exit(0);
}

let rawInput = '';
for await (const chunk of process.stdin) {
  rawInput += chunk;
}

if (!rawInput.trim()) {
  emit('allow');
}

let payload;
try {
  payload = JSON.parse(rawInput);
} catch {
  emit('allow');
}

const toolName = (payload?.toolCall?.name ?? '').toLowerCase();
const args = payload?.toolCall?.args ?? {};
const cwd = payload?.cwd || REPO_ROOT;

// Detect active Swarm worker role if running inside a role-locked workspace
let activeRole = process.env.PCR_AGENT_ROLE || null;
const roleFile = path.join(cwd, '.swarm_role');
if (!activeRole && fs.existsSync(roleFile)) {
  activeRole = fs.readFileSync(roleFile, 'utf8').trim();
}

// 1. Gate run_command
if (toolName === 'run_command') {
  const cmd = String(args.CommandLine ?? '');
  if (/--no-verify\b/.test(cmd)) {
    emit('deny', 'Harness Policy: Bypassing Git hooks with --no-verify is strictly prohibited.');
  }
  if (/--passWithNoTests\b/.test(cmd)) {
    emit('deny', 'Harness Policy: Running vitest --passWithNoTests to obtain a vacuous green pass is prohibited.');
  }
  if (/\bPCR_ALLOW_REFEREE_EDIT\s*=/.test(cmd)) {
    emit('deny', 'Harness Security: Agents cannot self-grant PCR_ALLOW_REFEREE_EDIT in shell commands.');
  }
  if (/(?:>|tee\b|sed\s+-i)\s*[^\n]*\b(?:contracts\/|scripts\/harness\/|scripts\/lint-redlines\.mjs)/.test(cmd)) {
    emit('deny', 'Harness Referee Lock: Shell modification of frozen contracts or gate scripts is prohibited.');
  }
  if (/git\s+push\s+.*(-f|--force)\b/.test(cmd)) {
    emit('deny', 'Harness Policy: Force pushing is prohibited.');
  }
  if (/rm\s+-rf\s+.*(\bcontracts\b|\bdocs\/prd\.md|\bdocs\/sdd\.md)/.test(cmd)) {
    emit('deny', 'Harness Policy: Deleting authoritative contracts or baseline docs is prohibited.');
  }
  emit('allow');
}

// 2. Gate write_file / edit_file
if (toolName === 'write_file' || toolName === 'edit_file') {
  const targetAbs = path.resolve(cwd, String(args.Path ?? ''));
  const relToCwd = path.relative(cwd, targetAbs).replace(/\\/g, '/');
  const relToRepo = path.relative(REPO_ROOT, targetAbs).replace(/\\/g, '/');
  let effectiveRel = relToCwd.startsWith('..') ? relToRepo : relToCwd;
  let effectiveRole = activeRole;

  if (process.env.PCR_ALLOW_REFEREE_EDIT !== '1') {
    const isRefereePath =
      effectiveRel.startsWith('contracts/') ||
      effectiveRel.startsWith('scripts/harness/') ||
      effectiveRel === 'scripts/lint-redlines.mjs';
    if (isRefereePath) {
      emit(
        'deny',
        `Harness Referee Lock: "${effectiveRel}" is write-locked by default to prevent false-green tampering. Ask the user before setting PCR_ALLOW_REFEREE_EDIT=1.`
      );
    }
    if (effectiveRel.startsWith('eval/') && effectiveRole !== 'verifier') {
      emit(
        'deny',
        `Harness Referee Lock: Only the independent "verifier" role may edit "${effectiveRel}" during verification (unlock with PCR_ALLOW_REFEREE_EDIT=1 only on explicit user instruction).`
      );
    }
  }

  const worktreeMatch = relToRepo.match(/^\.worktrees\/([^/]+)\/(.+)$/);
  if (worktreeMatch) {
    effectiveRole = worktreeMatch[1];
    effectiveRel = worktreeMatch[2];
  } else if (
    fs.existsSync(path.join(REPO_ROOT, '.worktrees')) &&
    /^(ios|backend-bff|backend-orchestrator)\//.test(relToRepo)
  ) {
    emit(
      'deny',
      `Harness Worktree Lock: Stage B isolated worktrees are active. Write inside /Users/shi/workspace/Post_Comments_Reader/.worktrees/<your-role>/${relToRepo} instead of the main workspace.`
    );
  }

  // Check role write-scope whitelist when role marker is active
  if (effectiveRole && effectiveRole !== 'coordinator') {
    const manifestPath = path.join(REPO_ROOT, '.agents/specs/task_manifest.json');
    if (fs.existsSync(manifestPath)) {
      const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
      const roleSpec = manifest.roles?.[effectiveRole];
      if (roleSpec && Array.isArray(roleSpec.allowed_write_paths)) {
        const allowed = roleSpec.allowed_write_paths.some((prefix) =>
          prefix === '*' || effectiveRel === prefix || effectiveRel.startsWith(prefix)
        );
        if (!allowed) {
          emit(
            'deny',
            `Harness Write-Scope Lock: Role "${effectiveRole}" is not permitted to modify "${effectiveRel}". Allowed paths: ${roleSpec.allowed_write_paths.join(', ')}`
          );
        }
      }
    }
  }

  // Universal pre-write architecture redlines across ALL agents
  const textToWrite = String(args.Content ?? args.Replacement ?? '');
  if (effectiveRel.startsWith('ios/ShareExtension/')) {
    for (const bad of ['import WebKit', 'import Vision', 'import SQLite3', 'import SQLCipher']) {
      if (textToWrite.includes(bad)) {
        emit('deny', `Harness Sandbox Lock: "${bad}" is banned inside ios/ShareExtension/ (<=15MB RAM & 0xdead10cc prevention).`);
      }
    }
  }
  if (/\.(swift|ts|py)$/.test(effectiveRel) && textToWrite.includes('VNRecognizeTextRequest')) {
    emit('deny', 'Harness Out-of-Scope Lock: Local screenshot OCR (VNRecognizeTextRequest) is excluded by PRD v2.5.');
  }
  if (effectiveRel.startsWith('backend-orchestrator/src/') && /\buser_id\b/.test(textToWrite)) {
    emit('deny', 'Harness ZDR Lock: backend-orchestrator must never process real user_id (use ephemeral_task_id only).');
  }
}

emit('allow');
