#!/usr/bin/env node
/**
 * Coordinator Worktree Deliverable & Write-Scope Verifier.
 * Deterministically blocks zero-write subagent hallucinations (`FLASH_LITE_NO_WRITE_HALLUCINATION`)
 * and out-of-scope file modifications before merging any subagent worktree or branch.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const IGNORED_PATH_PREFIXES = [
  'docs/architecture/',
  'docs/prd/',
  'ios/DerivedData/',
  'ios/PostCommentsReader.xcodeproj/',
  'ios/build/',
  '.turbo/'
];
const IGNORED_EXACT_NAMES = new Set(['.DS_Store', '.swarm_role']);

function readFlag(flag) {
  const idx = process.argv.indexOf(flag);
  if (idx < 0) return null;
  const val = process.argv[idx + 1];
  if (!val || val.startsWith('--')) {
    throw new Error(`Missing value for ${flag}`);
  }
  return val.trim();
}

function isIgnoredDeliverable(relPath) {
  const normalized = relPath.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!normalized) return true;
  const base = path.posix.basename(normalized);
  if (IGNORED_EXACT_NAMES.has(base)) return true;
  return IGNORED_PATH_PREFIXES.some((prefix) => normalized === prefix.slice(0, -1) || normalized.startsWith(prefix));
}

function cleanGitEnv() {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_WORK_TREE;
  delete env.GIT_COMMON_DIR;
  delete env.GIT_OBJECT_DIRECTORY;
  delete env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
  return env;
}

function runGit(args, cwd) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', env: cleanGitEnv() });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed in ${cwd}: ${res.stderr || res.stdout}`);
  }
  return res.stdout || '';
}

function collectWorktreeStatusFiles(worktreeDir) {
  const out = runGit(['status', '--porcelain', '--untracked-files=all'], worktreeDir);
  const files = [];
  for (const rawLine of out.split('\n')) {
    if (rawLine.length < 4) continue;
    const rawPath = rawLine.slice(3).trim();
    const effective = rawPath.includes(' -> ') ? rawPath.split(' -> ').pop().trim() : rawPath;
    const cleaned = effective.replace(/^"|"$/g, '').replace(/\\/g, '/');
    if (!isIgnoredDeliverable(cleaned)) {
      files.push(cleaned);
    }
  }
  return files;
}

function collectBranchCommittedFiles(repoDir, baseRef, branchRef) {
  const out = runGit(['diff', '--name-only', '--diff-filter=ACMRD', `${baseRef}...${branchRef}`], repoDir);
  return out
    .split('\n')
    .map((line) => line.trim().replace(/\\/g, '/'))
    .filter((rel) => rel.length > 0 && !isIgnoredDeliverable(rel));
}

function addWorktreeChanges(collected, worktreeDir) {
  if (!worktreeDir) return;
  const resolvedWt = path.resolve(worktreeDir);
  if (!fs.existsSync(resolvedWt)) {
    throw new Error(`[WORKTREE_MISSING] Worktree directory does not exist: ${resolvedWt}`);
  }
  for (const file of collectWorktreeStatusFiles(resolvedWt)) {
    collected.add(file);
  }
}

function addBranchChanges(collected, repoDir, baseRef, branchRef) {
  if (!branchRef) return;
  for (const file of collectBranchCommittedFiles(repoDir, baseRef, branchRef)) {
    collected.add(file);
  }
}

function findScopeViolations(changedFiles, allowPaths) {
  const normalizedAllowed = allowPaths.map((p) => p.trim().replace(/\\/g, '/')).filter(Boolean);
  if (normalizedAllowed.length === 0) return [];
  return changedFiles.filter(
    (rel) => !normalizedAllowed.some((prefix) => prefix === '*' || rel === prefix || rel.startsWith(prefix))
  );
}

export function verifyDeliverables({
  repoDir = ROOT,
  worktreeDir = null,
  branchRef = null,
  baseRef = 'main',
  allowPaths = []
}) {
  if (!worktreeDir && !branchRef) {
    throw new Error('Must specify at least one of --worktree <dir> or --branch <branchName>');
  }

  const collected = new Set();
  addWorktreeChanges(collected, worktreeDir);
  addBranchChanges(collected, repoDir, baseRef, branchRef);

  const changedFiles = [...collected].sort();
  if (changedFiles.length === 0) {
    return {
      ok: false,
      code: 'WORKTREE_EMPTY_DELIVERABLE',
      message:
        '[WORKTREE_EMPTY_DELIVERABLE] Zero deliverable file changes detected (blocks zero-write subagent hallucination).',
      changedFiles: []
    };
  }

  const violations = findScopeViolations(changedFiles, allowPaths);
  if (violations.length > 0) {
    return {
      ok: false,
      code: 'WORKTREE_SCOPE_VIOLATION',
      message: `[WORKTREE_SCOPE_VIOLATION] Out-of-scope file(s): ${violations.join(', ')}`,
      changedFiles,
      violations
    };
  }

  return { ok: true, code: 'OK', changedFiles };
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  try {
    const worktreeDir = readFlag('--worktree');
    const branchRef = readFlag('--branch');
    const baseRef = readFlag('--base') ?? 'main';
    const repoDir = readFlag('--repo') ?? ROOT;
    const allowRaw = readFlag('--allow-paths');
    const allowPaths = allowRaw ? allowRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];

    const verdict = verifyDeliverables({ repoDir, worktreeDir, branchRef, baseRef, allowPaths });
    if (!verdict.ok) {
      console.error(verdict.message);
      process.exit(1);
    }
    console.log(
      JSON.stringify({
        ok: true,
        count: verdict.changedFiles.length,
        changed_files: verdict.changedFiles
      })
    );
  } catch (err) {
    console.error(`[WORKTREE_VERIFY_ERROR] ${err.message}`);
    process.exit(1);
  }
}
