#!/usr/bin/env node
/**
 * Serial Local-Main Auto-Merge Queue for Standard-Scope LOW Risk Changes.
 * Enforces:
 * 1. Atomic serial lock so concurrent branches never race on main;
 * 2. Independent host-side deliverable scope check, diff risk scoring, and verify-red check;
 * 3. Only tier === LOW (with auto_merge_local_main === true and push_remote === false) enters merge;
 * 4. Merges in an isolated temporary worktree against latest local target branch, re-runs full
 *    verification commands, and atomically advances refs/heads/<targetBranch> (NEVER git push);
 * 5. Rolls back cleanly with zero damage to main on conflict, dirty main worktree, or failed verification.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { verifyDeliverables } from '../verify-worktree-deliverable.mjs';
import { isTestFilePath, loadRiskMap, scoreChanges } from './score-risk.mjs';
import { verifyRed } from './verify-red.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const ASSERTION_LINE_RE =
  /(\bexpect\s*\(|#expect\s*\(|#require\s*\(|\bassert(?:\.\w+)?\s*\(|\bXCTAssert)/;

function cleanSubprocessEnv() {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_WORK_TREE;
  delete env.GIT_COMMON_DIR;
  delete env.GIT_OBJECT_DIRECTORY;
  delete env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
  delete env.NODE_TEST_CONTEXT;
  return env;
}

function runGit(args, cwd) {
  const res = spawnSync('git', args, { cwd, encoding: 'utf8', env: cleanSubprocessEnv() });
  if (res.status !== 0) {
    throw new Error(`git ${args.join(' ')} failed: ${res.stderr || res.stdout}`);
  }
  return (res.stdout || '').trim();
}

function symlinkWorkspaceNodeModules(sourceRepo, targetWorktree) {
  const links = [];
  const linkIfNeeded = (relDir) => {
    const src = path.join(sourceRepo, relDir, 'node_modules');
    const dstParent = path.join(targetWorktree, relDir);
    const dst = path.join(dstParent, 'node_modules');
    if (fs.existsSync(src) && fs.existsSync(dstParent) && !fs.existsSync(dst)) {
      fs.symlinkSync(src, dst, 'dir');
      links.push(dst);
    }
  };
  linkIfNeeded('.');
  for (const rel of ['apps/server', 'apps/admin-web', 'apps/testbench/runner', 'apps/testbench/web']) {
    linkIfNeeded(rel);
  }
  const packagesDir = path.join(sourceRepo, 'packages');
  if (fs.existsSync(packagesDir)) {
    for (const entry of fs.readdirSync(packagesDir, { withFileTypes: true })) {
      if (entry.isDirectory()) linkIfNeeded(path.join('packages', entry.name));
    }
  }
  return links;
}

function computeAssertionDeltaFromDiff(diffText) {
  let inTest = false;
  let delta = 0;
  for (const line of diffText.split('\n')) {
    if (line.startsWith('+++ b/')) {
      inTest = isTestFilePath(line.slice(6));
      continue;
    }
    if (line.startsWith('+++ /dev/null') || line.startsWith('--- ')) continue;
    if (!inTest) continue;
    if (line.startsWith('+') && ASSERTION_LINE_RE.test(line.slice(1))) delta += 1;
    else if (line.startsWith('-') && ASSERTION_LINE_RE.test(line.slice(1))) delta -= 1;
  }
  return delta;
}

function collectBranchDiffSummary(repoDir, targetBranch, branchRef) {
  const nameStatus = runGit(['diff', '--name-status', `${targetBranch}...${branchRef}`], repoDir);
  const files = [];
  const deletedFiles = [];
  for (const line of nameStatus.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = trimmed.split('\t');
    const status = parts[0] ?? '';
    const rel = parts[parts.length - 1] ?? '';
    if (!rel) continue;
    files.push(rel);
    if (status.startsWith('D')) deletedFiles.push(rel);
  }
  const diffText = runGit(['diff', '-U0', `${targetBranch}...${branchRef}`], repoDir);
  return { files, deletedFiles, assertionNetDelta: computeAssertionDeltaFromDiff(diffText) };
}

function isTargetCheckedOutAndDirty(repoDir, targetBranch) {
  const headRef = spawnSync('git', ['symbolic-ref', '--short', 'HEAD'], {
    cwd: repoDir,
    encoding: 'utf8',
    env: cleanSubprocessEnv()
  });
  if (headRef.status !== 0 || (headRef.stdout || '').trim() !== targetBranch) {
    return { checkedOut: false, dirty: false };
  }
  const statusOut = runGit(['status', '--porcelain'], repoDir);
  return { checkedOut: true, dirty: statusOut.length > 0 };
}

function runVerificationCommands(commands, cwd) {
  const evidence = [];
  for (const item of commands) {
    const cmd = typeof item === 'string' ? item : item.cmd;
    const expectExit = typeof item === 'object' && Number.isSafeInteger(item.expect_exit) ? item.expect_exit : 0;
    const startedMs = Date.now();
    const res = spawnSync('sh', ['-c', cmd], {
      cwd,
      encoding: 'utf8',
      env: { ...cleanSubprocessEnv(), FORCE_COLOR: '0', PCR_UNATTENDED: '1', PCR_GATE_TELEMETRY: '0' },
      timeout: 300_000,
      maxBuffer: 16 * 1024 * 1024
    });
    const ok = res.status === expectExit;
    const tail = `${res.stdout ?? ''}\n${res.stderr ?? ''}`
      .split('\n')
      .map((l) => l.trimEnd())
      .filter(Boolean)
      .slice(-20)
      .join('\n');
    evidence.push({ cmd, expect_exit: expectExit, exit: res.status, ok, duration_ms: Date.now() - startedMs, tail });
    if (!ok) {
      return { ok: false, evidence };
    }
  }
  return { ok: true, evidence };
}

function acquireLock(lockDir, timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  while (true) {
    try {
      fs.mkdirSync(lockDir);
      return;
    } catch (err) {
      if (err?.code !== 'EEXIST' || Date.now() >= deadline) {
        throw new Error(`MERGE_QUEUE_LOCK_BUSY: unable to acquire ${lockDir}`);
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

export function processMergeCandidate({
  repoDir = ROOT,
  branchRef,
  targetBranch = 'main',
  allowPaths = [],
  verifyCommands = [],
  commitMessage = null,
  riskMapPath = null,
  skipVerifyRed = false
}) {
  if (!branchRef) {
    throw new Error('processMergeCandidate requires branchRef');
  }
  const gitCommonDir = runGit(['rev-parse', '--git-common-dir'], repoDir);
  const lockDir = path.resolve(repoDir, gitCommonDir, 'pcr-merge-queue.lock');
  acquireLock(lockDir);

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'pcr_merge_queue_'));
  const tmpWt = path.join(tmpBase, 'merge_wt');
  let links = [];

  try {
    const deliverable = verifyDeliverables({ repoDir, branchRef, baseRef: targetBranch, allowPaths });
    if (!deliverable.ok) {
      return {
        ok: false,
        action: 'BLOCKED_DELIVERABLE',
        code: deliverable.code,
        message: deliverable.message,
        branch: branchRef,
        merged: false
      };
    }

    const riskMap = riskMapPath ? loadRiskMap(riskMapPath) : loadRiskMap();
    const diffSummary = collectBranchDiffSummary(repoDir, targetBranch, branchRef);
    const risk = scoreChanges({ ...diffSummary, riskMap });

    if (!risk.auto_merge_local_main || risk.push_remote) {
      return {
        ok: true,
        action: 'DEFERRED_TO_HUMAN_REVIEW',
        tier: risk.tier,
        risk,
        branch: branchRef,
        target_branch: targetBranch,
        merged: false,
        push_remote: false
      };
    }

    let redVerdict = { ok: true, status: 'SKIPPED_BY_OPTION', checked: [], failures: [] };
    if (!skipVerifyRed) {
      redVerdict = verifyRed({ repoDir, baseRef: targetBranch, headRef: branchRef, verifyGreen: true });
      if (!redVerdict.ok) {
        return {
          ok: false,
          action: 'BLOCKED_VERIFY_RED',
          tier: risk.tier,
          risk,
          verify_red: redVerdict,
          branch: branchRef,
          merged: false
        };
      }
    }

    const mainState = isTargetCheckedOutAndDirty(repoDir, targetBranch);
    if (mainState.checkedOut && mainState.dirty) {
      return {
        ok: false,
        action: 'DEFERRED_MAIN_WORKTREE_DIRTY',
        tier: risk.tier,
        risk,
        branch: branchRef,
        message: `Local "${targetBranch}" worktree has uncommitted changes; preserving branch for manual merge.`,
        merged: false
      };
    }

    const expectedOldSha = runGit(['rev-parse', `refs/heads/${targetBranch}`], repoDir);
    runGit(['worktree', 'add', '--detach', tmpWt, expectedOldSha], repoDir);
    links = symlinkWorkspaceNodeModules(repoDir, tmpWt);

    const mergeRes = spawnSync('git', ['merge', '--squash', branchRef], {
      cwd: tmpWt,
      encoding: 'utf8',
      env: cleanSubprocessEnv()
    });
    if (mergeRes.status !== 0) {
      return {
        ok: false,
        action: 'BLOCKED_MERGE_CONFLICT',
        tier: risk.tier,
        risk,
        branch: branchRef,
        message: `${mergeRes.stdout ?? ''}\n${mergeRes.stderr ?? ''}`.trim(),
        merged: false
      };
    }

    const verifyRes = runVerificationCommands(verifyCommands, tmpWt);
    if (!verifyRes.ok) {
      return {
        ok: false,
        action: 'BLOCKED_POST_MERGE_VERIFY_FAILED',
        tier: risk.tier,
        risk,
        verify_red: redVerdict,
        verification_evidence: verifyRes.evidence,
        branch: branchRef,
        merged: false
      };
    }

    // Remove temporary symlinks before git commit so untracked symlink paths are never staged.
    for (const link of links) {
      try {
        fs.unlinkSync(link);
      } catch {
        // Best-effort symlink cleanup
      }
    }
    links = [];

    const finalMessage = commitMessage ?? `chore(unattended): auto-merge low-risk branch ${branchRef}`;
    const commitRes = spawnSync('git', ['commit', '-m', finalMessage], {
      cwd: tmpWt,
      encoding: 'utf8',
      env: cleanSubprocessEnv()
    });
    if (commitRes.status !== 0) {
      return {
        ok: false,
        action: 'BLOCKED_COMMIT_GATE_FAILED',
        tier: risk.tier,
        risk,
        message: `${commitRes.stdout ?? ''}\n${commitRes.stderr ?? ''}`.trim(),
        branch: branchRef,
        merged: false
      };
    }

    const newHeadSha = runGit(['rev-parse', 'HEAD'], tmpWt);
    // Atomic CAS update of local target branch only (NEVER pushes to remote).
    runGit(['update-ref', `refs/heads/${targetBranch}`, newHeadSha, expectedOldSha], repoDir);

    if (mainState.checkedOut && !mainState.dirty) {
      runGit(['reset', '--hard', newHeadSha], repoDir);
    }

    return {
      ok: true,
      action: 'AUTO_MERGED_LOCAL_MAIN',
      tier: risk.tier,
      risk,
      verify_red: redVerdict,
      verification_evidence: verifyRes.evidence,
      branch: branchRef,
      target_branch: targetBranch,
      previous_sha: expectedOldSha,
      merged_sha: newHeadSha,
      merged: true,
      push_remote: false
    };
  } finally {
    for (const link of links) {
      try {
        fs.unlinkSync(link);
      } catch {
        // Best-effort symlink cleanup
      }
    }
    spawnSync('git', ['worktree', 'remove', '--force', tmpWt], {
      cwd: repoDir,
      encoding: 'utf8',
      env: cleanSubprocessEnv()
    });
    fs.rmSync(tmpBase, { recursive: true, force: true });
    try {
      fs.rmdirSync(lockDir);
    } catch {
      // Best-effort lock release
    }
  }
}

function readFlag(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx < 0) return null;
  const val = argv[idx + 1];
  return val && !val.startsWith('--') ? val : null;
}

function main() {
  const argv = process.argv.slice(2);
  const repoDir = path.resolve(readFlag(argv, '--repo') ?? ROOT);
  const branchRef = readFlag(argv, '--branch');
  const targetBranch = readFlag(argv, '--target') ?? 'main';
  const allowRaw = readFlag(argv, '--allow-paths');
  const allowPaths = allowRaw ? allowRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
  const verifyRaw = readFlag(argv, '--verify-cmd');
  const verifyCommands = verifyRaw ? [verifyRaw] : [];
  const commitMessage = readFlag(argv, '--message');
  const riskMapPath = readFlag(argv, '--risk-map');
  const skipVerifyRed = argv.includes('--skip-verify-red');

  if (!branchRef) {
    console.error('Usage: node scripts/harness/merge-queue.mjs --branch <name> [--target main] [--allow-paths a,b] [--verify-cmd "..."]');
    process.exit(1);
  }

  const verdict = processMergeCandidate({
    repoDir,
    branchRef,
    targetBranch,
    allowPaths,
    verifyCommands,
    commitMessage,
    riskMapPath,
    skipVerifyRed
  });
  console.log(JSON.stringify(verdict, null, 2));
  process.exit(verdict.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
