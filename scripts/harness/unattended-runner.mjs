#!/usr/bin/env node
/**
 * Deterministic External State-Machine Runner for Unattended Tasks (B-ORC-03).
 * Controls the entire lifecycle outside the LLM context:
 *   ADMIT (validate-task-card) -> WORKTREE -> EXECUTE (pluggable executor with PCR_UNATTENDED=1)
 *   -> HOST VERIFY + CIRCUIT BREAKER -> RISK SCORE + VERIFY-RED + SERIAL MERGE QUEUE
 *   -> ISOLATED HANDOFF (`.agents/harness/runs/<task_id>/handoff.json`).
 *
 * Only this external runner issues final `DONE` status.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createBreakerState, hashTreeState, recordAttempt, saveBreakerState } from './circuit-breaker.mjs';
import { processMergeCandidate } from './merge-queue.mjs';
import { isTestFilePath } from './score-risk.mjs';
import { validateTaskCard } from './validate-task-card.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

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
  return (res.stdout || '').trimEnd();
}

function writeJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
}

function readOptionalJson(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function inspectWorktreeChanges(worktreeDir, baseBranch) {
  const statusOut = runGit(['status', '--porcelain', '--untracked-files=all'], worktreeDir);
  const changed = new Set();
  for (const line of statusOut.split('\n')) {
    if (line.length < 4) continue;
    const raw = line.slice(3).trim();
    const cleaned = (raw.includes(' -> ') ? raw.split(' -> ').pop().trim() : raw).replace(/^"|"$/g, '');
    if (cleaned) changed.add(cleaned);
  }
  const committedOut = runGit(['diff', '--name-only', `${baseBranch}..HEAD`], worktreeDir);
  for (const line of committedOut.split('\n')) {
    const cleaned = line.trim();
    if (cleaned) changed.add(cleaned);
  }
  const allFiles = [...changed].sort();
  const nonTestCount = allFiles.filter((f) => !isTestFilePath(f)).length;
  const fullDiff = `${statusOut}\n${runGit(['diff', baseBranch], worktreeDir)}`;
  return {
    allFiles,
    nonTestCount,
    hasUncommitted: statusOut.length > 0,
    treeStateHash: hashTreeState(fullDiff)
  };
}

function runAcceptanceCommands(commands, worktreeDir) {
  const evidence = [];
  for (const item of commands) {
    const startedMs = Date.now();
    const res = spawnSync('sh', ['-c', item.cmd], {
      cwd: worktreeDir,
      encoding: 'utf8',
      env: { ...cleanSubprocessEnv(), FORCE_COLOR: '0', PCR_UNATTENDED: '1', PCR_GATE_TELEMETRY: '0' },
      timeout: 300_000,
      maxBuffer: 16 * 1024 * 1024
    });
    const ok = res.status === item.expect_exit;
    const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`.trim();
    const tail = combined.split('\n').slice(-20).join('\n');
    evidence.push({
      label: item.label ?? item.cmd,
      cmd: item.cmd,
      expect_exit: item.expect_exit,
      exit: res.status,
      ok,
      duration_ms: Date.now() - startedMs,
      tail
    });
    if (!ok) {
      return { ok: false, failedOutput: combined, evidence };
    }
  }
  return { ok: true, failedOutput: '', evidence };
}

function ensureBranchCommitted(worktreeDir, taskId, goal) {
  const statusOut = runGit(['status', '--porcelain'], worktreeDir);
  if (!statusOut) return;
  runGit(['add', '-A'], worktreeDir);
  const res = spawnSync('git', ['commit', '-m', `chore(unattended): ${taskId} - ${goal.slice(0, 60)}`], {
    cwd: worktreeDir,
    encoding: 'utf8',
    env: cleanSubprocessEnv()
  });
  if (res.status !== 0) {
    throw new Error(`Worktree commit failed: ${res.stderr || res.stdout}`);
  }
}

export function runUnattendedTask({
  repoDir = ROOT,
  cardPath,
  executorCmd,
  baseBranch = 'main',
  runsRoot = null,
  riskMapPath = null,
  maxAttempts = 6,
  skipVerifyRed = false
}) {
  const absCardPath = path.resolve(cardPath);
  const card = JSON.parse(fs.readFileSync(absCardPath, 'utf8'));
  const taskId = typeof card?.task_id === 'string' && card.task_id.trim() ? card.task_id.trim() : `invalid-${Date.now()}`;
  const effectiveRunsRoot = runsRoot ? path.resolve(runsRoot) : path.join(repoDir, '.agents/harness/runs');
  const runDir = path.join(effectiveRunsRoot, taskId);
  const handoffPath = path.join(runDir, 'handoff.json');
  const agentReportPath = path.join(runDir, 'agent-report.json');
  const breakerPath = path.join(runDir, 'breaker-state.json');
  const lastFailurePath = path.join(runDir, 'last-failure.json');

  const admission = validateTaskCard(card, { repoDir });
  if (!admission.ok) {
    const handoff = {
      task_id: taskId,
      status: 'REJECTED_ADMISSION',
      errors: admission.errors,
      changed_files: [],
      verification_evidence: [],
      assumptions: [],
      blocker: { kind: 'admission_rejected', errors: admission.errors }
    };
    writeJson(handoffPath, handoff);
    return { ok: false, handoff, handoffPath };
  }

  const branchName = `unattended/${taskId}`;
  const tmpWtParent = fs.mkdtempSync(path.join(os.tmpdir(), `pcr_unattended_${taskId}_`));
  const worktreeDir = path.join(tmpWtParent, 'wt');
  const breaker = createBreakerState(card.budgets ?? {});
  saveBreakerState(breakerPath, breaker);

  let keepBranch = true;

  try {
    // Delete stale branch with same task_id if it does not point to current HEAD
    spawnSync('git', ['branch', '-D', branchName], { cwd: repoDir, encoding: 'utf8', env: cleanSubprocessEnv() });
    runGit(['worktree', 'add', '-b', branchName, worktreeDir, baseBranch], repoDir);

    let lastEvidence = [];
    let passedAcceptance = false;
    let agentReport = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      if (fs.existsSync(agentReportPath)) fs.rmSync(agentReportPath, { force: true });

      const execRes = spawnSync('sh', ['-c', executorCmd], {
        cwd: worktreeDir,
        encoding: 'utf8',
        env: {
          ...cleanSubprocessEnv(),
          PCR_UNATTENDED: '1',
          PCR_TASK_ID: taskId,
          PCR_TASK_CARD: absCardPath,
          PCR_WORKTREE_DIR: worktreeDir,
          PCR_RUN_DIR: runDir,
          PCR_AGENT_REPORT_PATH: agentReportPath,
          PCR_LAST_FAILURE_PATH: lastFailurePath,
          PCR_ATTEMPT_NUM: String(attempt),
          PCR_GATE_TELEMETRY: '0'
        },
        timeout: (breaker.budgets.max_duration_min + 2) * 60_000,
        maxBuffer: 16 * 1024 * 1024
      });

      agentReport = readOptionalJson(agentReportPath);
      if (agentReport?.status === 'NEEDS_HUMAN') {
        const handoff = {
          task_id: taskId,
          status: 'NEEDS_HUMAN',
          branch: branchName,
          attempts: attempt,
          summary: agentReport.summary ?? [],
          changed_files: inspectWorktreeChanges(worktreeDir, baseBranch).allFiles,
          verification_evidence: lastEvidence,
          assumptions: agentReport.assumptions ?? [],
          blocker: agentReport.blocker ?? { kind: 'spec_gap', message: 'Executor requested human decision' }
        };
        writeJson(handoffPath, handoff);
        return { ok: false, handoff, handoffPath };
      }

      const wtInfo = inspectWorktreeChanges(worktreeDir, baseBranch);
      let attemptError = '';
      if (execRes.status !== 0) {
        attemptError = `Executor exited ${execRes.status}\n${execRes.stdout ?? ''}\n${execRes.stderr ?? ''}`;
      } else {
        const acc = runAcceptanceCommands(card.acceptance_commands, worktreeDir);
        lastEvidence = acc.evidence;
        if (acc.ok) {
          passedAcceptance = true;
          break;
        }
        attemptError = acc.failedOutput;
      }

      writeJson(lastFailurePath, { attempt, error_tail: attemptError.split('\n').slice(-30).join('\n') });
      const cb = recordAttempt(breaker, {
        errorOutput: attemptError,
        treeStateHash: wtInfo.treeStateHash,
        nonTestFileCount: wtInfo.nonTestCount
      });
      saveBreakerState(breakerPath, cb.state);

      if (cb.tripped) {
        const handoff = {
          task_id: taskId,
          status: 'BLOCKED',
          branch: branchName,
          attempts: attempt,
          summary: agentReport?.summary ?? [],
          changed_files: wtInfo.allFiles,
          verification_evidence: lastEvidence,
          assumptions: agentReport?.assumptions ?? [],
          blocker: {
            kind: cb.code,
            reason: cb.reason,
            error_tail: attemptError.split('\n').slice(-20).join('\n')
          }
        };
        writeJson(handoffPath, handoff);
        return { ok: false, handoff, handoffPath };
      }
    }

    if (!passedAcceptance) {
      const handoff = {
        task_id: taskId,
        status: 'BLOCKED',
        branch: branchName,
        attempts: maxAttempts,
        changed_files: inspectWorktreeChanges(worktreeDir, baseBranch).allFiles,
        verification_evidence: lastEvidence,
        assumptions: agentReport?.assumptions ?? [],
        blocker: { kind: 'MAX_ATTEMPTS_EXHAUSTED', reason: `Reached max attempts (${maxAttempts})` }
      };
      writeJson(handoffPath, handoff);
      return { ok: false, handoff, handoffPath };
    }

    ensureBranchCommitted(worktreeDir, taskId, card.goal);

    const mergeVerdict = processMergeCandidate({
      repoDir,
      branchRef: branchName,
      targetBranch: baseBranch,
      allowPaths: card.allowed_write_paths,
      verifyCommands: card.acceptance_commands,
      commitMessage: `chore(unattended): ${taskId} - ${card.goal.slice(0, 60)}`,
      riskMapPath,
      skipVerifyRed
    });

    let finalStatus = 'BLOCKED';
    if (mergeVerdict.action === 'AUTO_MERGED_LOCAL_MAIN') {
      finalStatus = 'DONE';
      keepBranch = false;
    } else if (mergeVerdict.action === 'DEFERRED_TO_HUMAN_REVIEW') {
      finalStatus = 'READY_FOR_HUMAN_REVIEW';
    }

    const handoff = {
      task_id: taskId,
      status: finalStatus,
      delivery: mergeVerdict.action,
      tier: mergeVerdict.tier ?? null,
      branch: keepBranch ? branchName : null,
      merged_sha: mergeVerdict.merged_sha ?? null,
      push_remote: false,
      summary: agentReport?.summary ?? [card.goal],
      changed_files: mergeVerdict.risk?.files?.map((f) => f.file) ?? inspectWorktreeChanges(worktreeDir, baseBranch).allFiles,
      verification_evidence: mergeVerdict.verification_evidence ?? lastEvidence,
      assumptions: agentReport?.assumptions ?? [],
      risk: mergeVerdict.risk ?? null,
      verify_red: mergeVerdict.verify_red ?? null,
      blocker: finalStatus === 'BLOCKED' ? { kind: mergeVerdict.action, message: mergeVerdict.message ?? null } : null
    };
    writeJson(handoffPath, handoff);
    return { ok: finalStatus === 'DONE' || finalStatus === 'READY_FOR_HUMAN_REVIEW', handoff, handoffPath };
  } finally {
    spawnSync('git', ['worktree', 'remove', '--force', worktreeDir], {
      cwd: repoDir,
      encoding: 'utf8',
      env: cleanSubprocessEnv()
    });
    fs.rmSync(tmpWtParent, { recursive: true, force: true });
    if (!keepBranch) {
      spawnSync('git', ['branch', '-D', branchName], { cwd: repoDir, encoding: 'utf8', env: cleanSubprocessEnv() });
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
  const cardPath = readFlag(argv, '--card');
  const executorCmd = readFlag(argv, '--executor-cmd');
  if (!cardPath || !executorCmd) {
    console.error('Usage: node scripts/harness/unattended-runner.mjs --card <task_card.json> --executor-cmd "<cmd>" [--base main]');
    process.exit(1);
  }
  const result = runUnattendedTask({
    repoDir: path.resolve(readFlag(argv, '--repo') ?? ROOT),
    cardPath,
    executorCmd,
    baseBranch: readFlag(argv, '--base') ?? 'main',
    runsRoot: readFlag(argv, '--runs-dir'),
    riskMapPath: readFlag(argv, '--risk-map'),
    skipVerifyRed: argv.includes('--skip-verify-red')
  });
  console.log(JSON.stringify(result.handoff, null, 2));
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
