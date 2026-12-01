#!/usr/bin/env node
/**
 * Multi-Task Unattended Queue Scheduler.
 *
 * Consumes task cards from `<queueDir>/pending/` sequentially via `unattended-runner.mjs`,
 * enforces `depends_on` ordering + cycle detection so dependent cards never waste tokens
 * when upstream cards are still in `review/` or `blocked/`, and writes morning summary
 * reports (JSON + Markdown) to `<runsRoot>/queue-<runId>.{json,md}`.
 *
 * Subcommands:
 *   status      [--queue-dir .scratch/tasks] [--repo <dir>]
 *   run         --executor-cmd "<cmd>" [--queue-dir .scratch/tasks] [--base main]
 *               [--max-tasks 20] [--max-total-min 180] [--dry-run]
 *   mark-merged <task_id> [--queue-dir .scratch/tasks]
 *   requeue     <task_id> [--queue-dir .scratch/tasks]
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runUnattendedTask } from "./unattended-runner.mjs";
import { validateTaskCard } from "./validate-task-card.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DEFAULT_QUEUE_REL = ".scratch/tasks";
const DEFAULT_MAX_TASKS = 20;
const DEFAULT_MAX_TOTAL_MIN = 180;
const QUEUE_BUCKETS = ["pending", "done", "review", "blocked"];

export function ensureQueueDirs(queueDir) {
  const dirs = {};
  for (const bucket of QUEUE_BUCKETS) {
    const abs = path.join(queueDir, bucket);
    fs.mkdirSync(abs, { recursive: true });
    dirs[bucket] = abs;
  }
  return dirs;
}

function readJsonCardSafe(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    return { ok: true, card: parsed, error: null };
  } catch (err) {
    return { ok: false, card: null, error: err instanceof Error ? err.message : String(err) };
  }
}

function deriveTaskIdFromFile(filePath, card) {
  if (typeof card?.task_id === "string" && card.task_id.trim().length > 0) {
    return card.task_id.trim();
  }
  return path.basename(filePath, ".json");
}

function scanBucketCards(bucketDir, bucketName) {
  if (!fs.existsSync(bucketDir)) return [];
  const files = fs
    .readdirSync(bucketDir)
    .filter((name) => name.endsWith(".json"))
    .sort();
  return files.map((fileName) => {
    const filePath = path.join(bucketDir, fileName);
    const parsed = readJsonCardSafe(filePath);
    const taskId = deriveTaskIdFromFile(filePath, parsed.card);
    const priority = Number.isSafeInteger(parsed.card?.priority) ? parsed.card.priority : 100;
    const dependsOn = Array.isArray(parsed.card?.depends_on) ? parsed.card.depends_on : [];
    return {
      bucket: bucketName,
      fileName,
      filePath,
      taskId,
      priority,
      dependsOn,
      parseOk: parsed.ok,
      parseError: parsed.error,
      card: parsed.card,
    };
  });
}

function sortPendingEntries(entries) {
  return [...entries].sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.fileName.localeCompare(b.fileName);
  });
}

function markCycleNodes(trail, targetId, inCycle) {
  const startIdx = trail.indexOf(targetId);
  for (const node of trail.slice(Math.max(0, startIdx))) {
    inCycle.add(node);
  }
}

function detectDependencyCycles(pendingById) {
  const state = new Map();
  const inCycle = new Set();

  const visit = (taskId, trail) => {
    const current = state.get(taskId) ?? 0;
    if (current === 2) return;
    if (current === 1) {
      markCycleNodes(trail, taskId, inCycle);
      return;
    }
    state.set(taskId, 1);
    const deps = pendingById.get(taskId)?.dependsOn ?? [];
    const nextTrail = [...trail, taskId];
    for (const depId of deps) {
      if (pendingById.has(depId)) visit(depId, nextTrail);
    }
    state.set(taskId, 2);
  };

  for (const taskId of pendingById.keys()) {
    visit(taskId, []);
  }
  return inCycle;
}

function buildBucketLookup(buckets) {
  const taskStateById = new Map();
  for (const [bucketName, entries] of Object.entries(buckets)) {
    for (const entry of entries) {
      if (!taskStateById.has(entry.taskId) || bucketName === "done") {
        taskStateById.set(entry.taskId, bucketName);
      }
    }
  }
  return taskStateById;
}

function evaluatePendingCard(entry, { repoDir, taskStateById, cycleIds }) {
  if (!entry.parseOk) {
    return {
      readiness: "INVALID_CARD",
      reason: `JSON parse failed: ${entry.parseError}`,
      missingDependencies: [],
    };
  }
  const admission = validateTaskCard(entry.card, { repoDir });
  if (!admission.ok) {
    return {
      readiness: "INVALID_CARD",
      reason: admission.errors.join("; "),
      missingDependencies: [],
    };
  }
  if (cycleIds.has(entry.taskId)) {
    return {
      readiness: "CYCLE_DETECTED",
      reason: `Circular depends_on involving "${entry.taskId}"`,
      missingDependencies: entry.dependsOn.map((id) => ({
        task_id: id,
        state: taskStateById.get(id) ?? "missing",
      })),
    };
  }
  const missingDependencies = entry.dependsOn
    .filter((depId) => taskStateById.get(depId) !== "done")
    .map((depId) => ({ task_id: depId, state: taskStateById.get(depId) ?? "missing" }));

  if (missingDependencies.length > 0) {
    const desc = missingDependencies.map((d) => `${d.task_id}(${d.state})`).join(", ");
    return {
      readiness: "DEFERRED_DEPENDENCY",
      reason: `Waiting for upstream done: ${desc}`,
      missingDependencies,
    };
  }
  return { readiness: "READY", reason: null, missingDependencies: [] };
}

export function inspectQueueStatus({
  repoDir = ROOT,
  queueDir = path.join(ROOT, DEFAULT_QUEUE_REL),
} = {}) {
  const absQueueDir = path.resolve(queueDir);
  const dirs = ensureQueueDirs(absQueueDir);
  const buckets = {
    pending: sortPendingEntries(scanBucketCards(dirs.pending, "pending")),
    done: scanBucketCards(dirs.done, "done"),
    review: scanBucketCards(dirs.review, "review"),
    blocked: scanBucketCards(dirs.blocked, "blocked"),
  };
  const taskStateById = buildBucketLookup(buckets);
  const pendingById = new Map(buckets.pending.map((e) => [e.taskId, e]));
  const cycleIds = detectDependencyCycles(pendingById);

  const pendingEvaluated = buckets.pending.map((entry) => {
    const evalRes = evaluatePendingCard(entry, { repoDir, taskStateById, cycleIds });
    return {
      task_id: entry.taskId,
      file: entry.fileName,
      file_path: entry.filePath,
      priority: entry.priority,
      depends_on: entry.dependsOn,
      readiness: evalRes.readiness,
      reason: evalRes.reason,
      missing_dependencies: evalRes.missingDependencies,
    };
  });

  return {
    queue_dir: absQueueDir,
    counts: {
      pending: buckets.pending.length,
      ready: pendingEvaluated.filter((e) => e.readiness === "READY").length,
      deferred_dependency: pendingEvaluated.filter((e) => e.readiness === "DEFERRED_DEPENDENCY")
        .length,
      cycle_detected: pendingEvaluated.filter((e) => e.readiness === "CYCLE_DETECTED").length,
      invalid: pendingEvaluated.filter((e) => e.readiness === "INVALID_CARD").length,
      done: buckets.done.length,
      review: buckets.review.length,
      blocked: buckets.blocked.length,
    },
    pending: pendingEvaluated,
    done: buckets.done.map((e) => ({ task_id: e.taskId, file: e.fileName })),
    review: buckets.review.map((e) => ({ task_id: e.taskId, file: e.fileName })),
    blocked: buckets.blocked.map((e) => ({ task_id: e.taskId, file: e.fileName })),
  };
}

function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // ESRCH / EPERM: process does not exist or cannot be signaled by current user.
    return false;
  }
}

function acquireQueueLock(queueDir) {
  const lockPath = path.join(queueDir, ".queue.lock");
  const writeLock = () => {
    const fd = fs.openSync(lockPath, "wx");
    try {
      const payload = JSON.stringify({ pid: process.pid, acquired_at_epoch_ms: Date.now() });
      fs.writeFileSync(fd, `${payload}\n`, "utf8");
    } finally {
      fs.closeSync(fd);
    }
  };
  try {
    writeLock();
    return lockPath;
  } catch (err) {
    if (err?.code !== "EEXIST") throw err;
    const existing = readJsonCardSafe(lockPath);
    if (existing.ok && isProcessAlive(existing.card?.pid)) {
      throw new Error(
        `QUEUE_LOCKED: another unattended queue is running (pid=${existing.card.pid})`,
      );
    }
    fs.rmSync(lockPath, { force: true });
    writeLock();
    return lockPath;
  }
}

function releaseQueueLock(lockPath) {
  if (lockPath && fs.existsSync(lockPath)) {
    fs.rmSync(lockPath, { force: true });
  }
}

function moveCardFile(srcPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const destPath = path.join(destDir, path.basename(srcPath));
  fs.renameSync(srcPath, destPath);
  return destPath;
}

function resolveTargetBucket(handoffStatus) {
  if (handoffStatus === "DONE") return "done";
  if (handoffStatus === "READY_FOR_HUMAN_REVIEW") return "review";
  return "blocked";
}

function formatQueueReportMarkdown(report) {
  const lines = [
    `# Unattended Queue Summary (${report.run_id})`,
    "",
    `- Started: \`${report.started_at_iso}\``,
    `- Finished: \`${report.finished_at_iso}\``,
    `- Duration: \`${report.duration_ms}ms\``,
    `- Dry Run: \`${String(report.dry_run)}\``,
    `- Stopped Reason: \`${report.stopped_reason}\``,
    "",
    "## Executed Tasks",
    "",
  ];
  if (report.executed.length === 0) {
    lines.push("_None_");
  } else {
    lines.push("| Task ID | Status | Target Bucket | Branch | Duration (ms) |");
    lines.push("| --- | --- | --- | --- | --- |");
    for (const item of report.executed) {
      lines.push(
        `| \`${item.task_id}\` | \`${item.status}\` | \`${item.moved_to}\` | ${item.branch ? `\`${item.branch}\`` : "-"} | ${item.duration_ms} |`,
      );
    }
  }
  lines.push("", "## Remaining Pending Tasks", "");
  if (report.remaining_pending.length === 0) {
    lines.push("_None_");
  } else {
    lines.push("| Task ID | Readiness | Reason |");
    lines.push("| --- | --- | --- |");
    for (const item of report.remaining_pending) {
      lines.push(`| \`${item.task_id}\` | \`${item.readiness}\` | ${item.reason ?? "-"} |`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function writeQueueReports(runsRoot, report) {
  fs.mkdirSync(runsRoot, { recursive: true });
  const jsonPath = path.join(runsRoot, `queue-${report.run_id}.json`);
  const mdPath = path.join(runsRoot, `queue-${report.run_id}.md`);
  fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  fs.writeFileSync(mdPath, formatQueueReportMarkdown(report), "utf8");
  return { jsonPath, mdPath };
}

function archiveInvalidCards(snapshot, dirs, executed) {
  let archivedCount = 0;
  for (const item of snapshot.pending) {
    if (item.readiness !== "INVALID_CARD") continue;
    moveCardFile(item.file_path, dirs.blocked);
    executed.push({
      task_id: item.task_id,
      status: "REJECTED_ADMISSION",
      moved_to: "blocked",
      branch: null,
      handoff_path: null,
      duration_ms: 0,
      reason: item.reason,
    });
    archivedCount += 1;
  }
  return archivedCount;
}

function checkGlobalStopReason({ executedCount, maxTasks, startedMs, nowMs, maxTotalMin }) {
  if (executedCount >= maxTasks) {
    return "MAX_TASKS_REACHED";
  }
  if (nowMs() - startedMs >= maxTotalMin * 60_000) {
    return "MAX_TOTAL_DURATION_REACHED";
  }
  return null;
}

function executeSingleQueueCard({
  nextCard,
  dirs,
  repoDir,
  executorCmd,
  baseBranch,
  runsRoot,
  riskMapPath,
  skipVerifyRed,
  taskRunner,
  nowMs,
}) {
  const taskStartedMs = nowMs();
  const res = taskRunner({
    repoDir,
    cardPath: nextCard.file_path,
    executorCmd,
    baseBranch,
    runsRoot,
    riskMapPath,
    skipVerifyRed,
  });
  const status = res?.handoff?.status ?? "BLOCKED";
  const targetBucket = resolveTargetBucket(status);
  moveCardFile(nextCard.file_path, dirs[targetBucket]);
  return {
    task_id: nextCard.task_id,
    status,
    moved_to: targetBucket,
    branch: res?.handoff?.branch ?? null,
    handoff_path: res?.handoffPath ?? null,
    duration_ms: Math.max(0, nowMs() - taskStartedMs),
    reason: res?.handoff?.blocker?.reason ?? res?.handoff?.blocker?.kind ?? null,
  };
}

function drainQueueLoop(ctx, executed) {
  while (true) {
    const stop = checkGlobalStopReason({
      executedCount: executed.length,
      maxTasks: ctx.maxTasks,
      startedMs: ctx.startedMs,
      nowMs: ctx.nowMs,
      maxTotalMin: ctx.maxTotalMin,
    });
    if (stop !== null) return stop;

    const snapshot = inspectQueueStatus({ repoDir: ctx.repoDir, queueDir: ctx.absQueueDir });
    if (archiveInvalidCards(snapshot, ctx.dirs, executed) > 0) continue;

    const nextReady = snapshot.pending.find((item) => item.readiness === "READY");
    if (!nextReady) {
      return snapshot.pending.length === 0 ? "QUEUE_DRAINED" : "NO_READY_TASKS";
    }
    executed.push(executeSingleQueueCard({ ...ctx, nextCard: nextReady }));
  }
}

export function runUnattendedQueue({
  repoDir = ROOT,
  queueDir = path.join(ROOT, DEFAULT_QUEUE_REL),
  executorCmd = "",
  baseBranch = "main",
  runsRoot = null,
  riskMapPath = null,
  maxTasks = DEFAULT_MAX_TASKS,
  maxTotalMin = DEFAULT_MAX_TOTAL_MIN,
  dryRun = false,
  skipVerifyRed = false,
  taskRunner = runUnattendedTask,
  nowMs = () => Date.now(),
} = {}) {
  const absQueueDir = path.resolve(queueDir);
  const effectiveRunsRoot = runsRoot
    ? path.resolve(runsRoot)
    : path.join(repoDir, ".agents/harness/runs");
  const dirs = ensureQueueDirs(absQueueDir);
  const startedMs = nowMs();
  const runId = `${new Date(startedMs).toISOString().replace(/[:.]/g, "-")}_${process.pid}`;

  if (!dryRun && (!executorCmd || executorCmd.trim().length === 0)) {
    throw new Error("QUEUE_EXECUTOR_REQUIRED: --executor-cmd is required unless --dry-run is set");
  }

  const lockPath = dryRun ? null : acquireQueueLock(absQueueDir);
  const executed = [];
  let stoppedReason = "DRY_RUN";

  try {
    if (!dryRun) {
      stoppedReason = drainQueueLoop(
        {
          repoDir,
          absQueueDir,
          dirs,
          executorCmd,
          baseBranch,
          runsRoot: effectiveRunsRoot,
          riskMapPath,
          maxTasks,
          maxTotalMin,
          startedMs,
          skipVerifyRed,
          taskRunner,
          nowMs,
        },
        executed,
      );
    }
  } finally {
    releaseQueueLock(lockPath);
  }

  const finalSnapshot = inspectQueueStatus({ repoDir, queueDir: absQueueDir });
  const finishedMs = nowMs();
  const report = {
    run_id: runId,
    queue_dir: absQueueDir,
    dry_run: dryRun,
    started_at_iso: new Date(startedMs).toISOString(),
    finished_at_iso: new Date(finishedMs).toISOString(),
    duration_ms: Math.max(0, finishedMs - startedMs),
    stopped_reason: stoppedReason,
    executed,
    remaining_pending: finalSnapshot.pending,
    final_counts: finalSnapshot.counts,
  };
  const reportPaths = writeQueueReports(effectiveRunsRoot, report);
  return { ok: true, report, ...reportPaths };
}

function findCardByTaskId(bucketDir, taskId) {
  const cards = scanBucketCards(bucketDir, path.basename(bucketDir));
  return cards.find((entry) => entry.taskId === taskId) ?? null;
}

export function markQueueTaskMerged({ taskId, queueDir = path.join(ROOT, DEFAULT_QUEUE_REL) }) {
  const dirs = ensureQueueDirs(path.resolve(queueDir));
  const found = findCardByTaskId(dirs.review, taskId);
  if (!found) {
    throw new Error(`TASK_NOT_IN_REVIEW: "${taskId}" not found in ${dirs.review}`);
  }
  const destPath = moveCardFile(found.filePath, dirs.done);
  return { ok: true, task_id: taskId, moved_from: "review", moved_to: "done", path: destPath };
}

export function requeueBlockedTask({ taskId, queueDir = path.join(ROOT, DEFAULT_QUEUE_REL) }) {
  const dirs = ensureQueueDirs(path.resolve(queueDir));
  const found = findCardByTaskId(dirs.blocked, taskId);
  if (!found) {
    throw new Error(`TASK_NOT_IN_BLOCKED: "${taskId}" not found in ${dirs.blocked}`);
  }
  const destPath = moveCardFile(found.filePath, dirs.pending);
  return { ok: true, task_id: taskId, moved_from: "blocked", moved_to: "pending", path: destPath };
}

function readFlag(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx < 0) return null;
  const val = argv[idx + 1];
  return val && !val.startsWith("--") ? val : null;
}

function parsePositiveIntFlag(argv, flag, fallback) {
  const raw = readFlag(argv, flag);
  if (raw === null) return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`INVALID_FLAG: ${flag} must be a positive integer (got "${raw}")`);
  }
  return parsed;
}

function printUsage() {
  console.error(
    [
      "Usage:",
      "  node scripts/harness/unattended-queue.mjs status [--queue-dir .scratch/tasks]",
      '  node scripts/harness/unattended-queue.mjs run --executor-cmd "<cmd>" [--queue-dir .scratch/tasks] [--base main] [--max-tasks 20] [--max-total-min 180] [--dry-run]',
      "  node scripts/harness/unattended-queue.mjs mark-merged <task_id> [--queue-dir .scratch/tasks]",
      "  node scripts/harness/unattended-queue.mjs requeue <task_id> [--queue-dir .scratch/tasks]",
    ].join("\n"),
  );
}

function requirePositionalTaskId(argv) {
  const taskId = argv[1];
  if (!taskId || taskId.startsWith("--")) {
    printUsage();
    process.exit(1);
  }
  return taskId;
}

function handleRunCommand(argv, repoDir, queueDir) {
  const res = runUnattendedQueue({
    repoDir,
    queueDir,
    executorCmd: readFlag(argv, "--executor-cmd") ?? "",
    baseBranch: readFlag(argv, "--base") ?? "main",
    runsRoot: readFlag(argv, "--runs-dir"),
    riskMapPath: readFlag(argv, "--risk-map"),
    maxTasks: parsePositiveIntFlag(argv, "--max-tasks", DEFAULT_MAX_TASKS),
    maxTotalMin: parsePositiveIntFlag(argv, "--max-total-min", DEFAULT_MAX_TOTAL_MIN),
    dryRun: argv.includes("--dry-run"),
    skipVerifyRed: argv.includes("--skip-verify-red"),
  });
  console.log(
    JSON.stringify({ ...res.report, report_json: res.jsonPath, report_md: res.mdPath }, null, 2),
  );
}

const CLI_HANDLERS = {
  status: (_argv, repoDir, queueDir) => {
    console.log(JSON.stringify(inspectQueueStatus({ repoDir, queueDir }), null, 2));
  },
  run: handleRunCommand,
  "mark-merged": (argv, _repoDir, queueDir) => {
    console.log(
      JSON.stringify(
        markQueueTaskMerged({ taskId: requirePositionalTaskId(argv), queueDir }),
        null,
        2,
      ),
    );
  },
  requeue: (argv, _repoDir, queueDir) => {
    console.log(
      JSON.stringify(
        requeueBlockedTask({ taskId: requirePositionalTaskId(argv), queueDir }),
        null,
        2,
      ),
    );
  },
};

function main() {
  const argv = process.argv.slice(2);
  const subcommand = argv[0];
  const handler = subcommand ? CLI_HANDLERS[subcommand] : undefined;
  if (!handler) {
    printUsage();
    process.exit(1);
  }
  const repoDir = path.resolve(readFlag(argv, "--repo") ?? ROOT);
  const queueDir = path.resolve(
    readFlag(argv, "--queue-dir") ?? path.join(repoDir, DEFAULT_QUEUE_REL),
  );
  handler(argv, repoDir, queueDir);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
