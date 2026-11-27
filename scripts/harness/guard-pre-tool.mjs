#!/usr/bin/env node
/**
 * Antigravity PreToolUse Lifecycle Guard (Converged Monorepo v2.9+).
 * Enforces:
 * 1. Worktree-aware role write-path whitelists when .swarm_role or PCR_AGENT_ROLE is set;
 * 2. Pre-write content redlines (ShareExtension imports, OCR modules, ZDR userId leaks, BFF /v2/ops routes);
 * 3. Shell command safety anchored at command boundaries (preventing false positives on non-shell heredocs or commit messages).
 */
import fs from 'node:fs';
import path from 'node:path';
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

/**
 * Strips non-shell heredoc bodies (e.g. `python3 - << 'EOF' ... EOF`, `cat << 'EOF' ... EOF`)
 * while preserving heredocs piped into `sh`, `bash`, or `zsh` so shell bypasses inside shell heredocs remain caught.
 */
function stripNonShellHeredocs(cmd) {
  const lines = cmd.split('\n');
  const out = [];
  let endMarker = null;

  for (const line of lines) {
    if (endMarker !== null) {
      if (line.trim() === endMarker) {
        endMarker = null;
      }
      continue;
    }
    const hdMatch = line.match(/<<-?\s*['"]?([A-Za-z0-9_]+)['"]?/);
    if (hdMatch) {
      const beforeHd = line.slice(0, hdMatch.index);
      const isShellInterpreter = /\b(?:sh|bash|zsh|dash|ksh)\b[^;&|]*$/.test(beforeHd);
      out.push(line);
      if (!isShellInterpreter) {
        endMarker = hdMatch[1];
      }
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

function stripCommitMessageLiterals(cmd) {
  return cmd
    .replace(/(?:-m|--message)(?:\s+|=)"(?:\\.|[^"\\])*"/g, '-m ""')
    .replace(/(?:-m|--message)(?:\s+|=)'[^']*'/g, "-m ''");
}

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
const cwd = payload?.cwd || SCRIPT_REPO_ROOT;
const WORKTREE_ROOT = resolveWorktreeRoot(cwd);

let activeRole = process.env.PCR_AGENT_ROLE || null;
const roleFile = path.join(WORKTREE_ROOT, '.swarm_role');
if (!activeRole && fs.existsSync(roleFile)) {
  activeRole = fs.readFileSync(roleFile, 'utf8').trim();
}

const CMD_START = String.raw`(?:^|[;&|(\x60]\s*|\$\(\s*|(?:sh|bash|zsh)\s+(?:-[a-zA-Z]+\s+)*["']\s*)`;

// 1. Gate run_command
if (toolName === 'run_command') {
  const rawCmd = String(args.CommandLine ?? '');
  const shellSurface = stripCommitMessageLiterals(stripNonShellHeredocs(rawCmd));

  const gitHookBypassRe = new RegExp(
    `${CMD_START}(?:env\\s+|command\\s+)?git\\b(?:\\s+-[Cc]\\s+\\S+)*\\s+(?:commit|merge|cherry-pick|push|am|rebase)\\b[^\\n;&|]*(?:\\s--no-verify\\b|\\s-[a-zA-Z]*n[a-zA-Z]*\\b)`,
    'm'
  );
  if (gitHookBypassRe.test(shellSurface) || new RegExp(`${CMD_START}HUSKY=0\\b`, 'm').test(shellSurface)) {
    emit('deny', 'Harness Policy: Bypassing Git hooks with --no-verify / -n is strictly prohibited.');
  }

  const passNoTestsRe = new RegExp(
    `${CMD_START}(?:pnpm|npm|npx|yarn|vitest|node)\\b[^\\n;&|]*\\s--passWithNoTests\\b`,
    'm'
  );
  if (passNoTestsRe.test(shellSurface)) {
    emit('deny', 'Harness Policy: Running vitest --passWithNoTests to obtain a vacuous green pass is prohibited.');
  }

  const selfGrantRefereeRe = new RegExp(
    `${CMD_START}(?:export\\s+|env\\s+)?PCR_ALLOW_REFEREE_EDIT\\s*=`,
    'm'
  );
  if (selfGrantRefereeRe.test(shellSurface)) {
    emit('deny', 'Harness Security: Agents cannot self-grant PCR_ALLOW_REFEREE_EDIT in shell commands.');
  }

  if (/(?:>|tee\b|sed\s+-i)\s*[^\n]*\b(?:contracts\/|scripts\/harness\/|scripts\/lint-redlines\.mjs)/.test(shellSurface)) {
    emit('deny', 'Harness Referee Lock: Shell modification of frozen contracts or gate scripts is prohibited.');
  }

  const forcePushRe = new RegExp(
    `${CMD_START}(?:env\\s+|command\\s+)?git\\b(?:\\s+-[Cc]\\s+\\S+)*\\s+push\\b[^\\n;&|]*\\s(?:-f|--force|--force-with-lease)\\b`,
    'm'
  );
  if (forcePushRe.test(shellSurface)) {
    emit('deny', 'Harness Policy: Force pushing is prohibited.');
  }

  const deleteAuthoritativeRe = new RegExp(
    `${CMD_START}rm\\s+-[a-zA-Z]*r[a-zA-Z]*\\s+[^\\n]*\\b(?:contracts|packages\\/contracts|docs\\/prd\\.md|docs\\/sdd\\.md)\\b`,
    'm'
  );
  if (deleteAuthoritativeRe.test(shellSurface)) {
    emit('deny', 'Harness Policy: Deleting authoritative contracts or baseline docs is prohibited.');
  }

  emit('allow');
}

// 2. Gate write_file / edit_file
if (toolName === 'write_file' || toolName === 'edit_file') {
  const targetAbs = path.resolve(cwd, String(args.Path ?? ''));
  const relToWorktree = path.relative(WORKTREE_ROOT, targetAbs).replace(/\\/g, '/');
  const relToScriptRepo = path.relative(SCRIPT_REPO_ROOT, targetAbs).replace(/\\/g, '/');
  let effectiveRel = !relToWorktree.startsWith('..') ? relToWorktree : relToScriptRepo;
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
    if (
      (effectiveRel.startsWith('eval/') || effectiveRel.startsWith('evals/')) &&
      effectiveRole &&
      effectiveRole !== 'verifier' &&
      effectiveRole !== 'testbench'
    ) {
      emit(
        'deny',
        `Harness Referee Lock: Role "${effectiveRole}" may not edit "${effectiveRel}" without verifier/testbench scope or PCR_ALLOW_REFEREE_EDIT=1.`
      );
    }
  }

  const worktreeMatch = effectiveRel.match(/^\.worktrees\/([^/]+)\/(.+)$/);
  if (worktreeMatch) {
    effectiveRole = worktreeMatch[1];
    effectiveRel = worktreeMatch[2];
  }

  // Check role write-scope whitelist when role marker is active
  if (effectiveRole && effectiveRole !== 'coordinator') {
    const manifestCandidate = fs.existsSync(path.join(WORKTREE_ROOT, '.agents/specs/task_manifest.json'))
      ? path.join(WORKTREE_ROOT, '.agents/specs/task_manifest.json')
      : path.join(SCRIPT_REPO_ROOT, '.agents/specs/task_manifest.json');
    if (fs.existsSync(manifestCandidate)) {
      const manifest = JSON.parse(fs.readFileSync(manifestCandidate, 'utf8'));
      const roleSpec = manifest.roles?.[effectiveRole];
      if (roleSpec && Array.isArray(roleSpec.allowed_write_paths)) {
        const allowed = roleSpec.allowed_write_paths.some(
          (prefix) => prefix === '*' || effectiveRel === prefix || effectiveRel.startsWith(prefix)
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
  if (/\.(swift|ts|tsx|py)$/.test(effectiveRel) && textToWrite.includes('VNRecognizeTextRequest')) {
    emit('deny', 'Harness Out-of-Scope Lock: Local screenshot OCR (VNRecognizeTextRequest) is excluded by PRD.');
  }
  if (effectiveRel.startsWith('backend-orchestrator/src/') && /\buser_id\b/.test(textToWrite)) {
    emit('deny', 'Harness ZDR Lock: backend-orchestrator must never process real user_id (use ephemeral_task_id only).');
  }
  if (
    (effectiveRel.startsWith('apps/server/src/modules/editorial/') ||
      effectiveRel.startsWith('apps/server/src/modules/llm-substrate/') ||
      effectiveRel.startsWith('apps/server/src/modules/tts-substrate/')) &&
    /\b(?:userId|user_id)\b/.test(textToWrite)
  ) {
    emit('deny', 'Harness ZDR Lock: Editorial/LLM/TTS substrate must never reference real userId or user_id.');
  }
  if (effectiveRel === 'apps/server/src/entry/bff.ts') {
    const stripped = textToWrite.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    if (/\/v2\/ops\b/.test(stripped)) {
      emit('deny', 'Harness Production Gateway Lock: apps/server/src/entry/bff.ts must never register /v2/ops routes.');
    }
  }
}

emit('allow');
