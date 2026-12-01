import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  ensureQueueDirs,
  inspectQueueStatus,
  markQueueTaskMerged,
  requeueBlockedTask,
  runUnattendedQueue,
} from "./harness/unattended-queue.mjs";
import { validateTaskCard } from "./harness/validate-task-card.mjs";

const STRIPPED_ENV_KEYS = new Set([
  "GIT_DIR",
  "GIT_INDEX_FILE",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "NODE_TEST_CONTEXT",
]);

function cleanGitEnv() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !STRIPPED_ENV_KEYS.has(key)),
  );
}

function makeCard(taskId, overrides = {}) {
  return {
    version: 1,
    task_id: taskId,
    type: "maintenance",
    goal: `Complete deterministic maintenance for ${taskId}`,
    allowed_write_paths: ["apps/admin-web/src/views/", "apps/admin-web/tests/"],
    locked_contracts: [],
    depends_on: [],
    acceptance_commands: [
      {
        label: "Run unit test",
        cmd: "node --test apps/admin-web/tests/*.test.mjs",
        expect_exit: 0,
      },
    ],
    budgets: { max_duration_min: 10, max_same_error_retries: 2, max_non_test_files: 5 },
    ...overrides,
  };
}

function writePendingCard(queueDir, card, fileName = `${card.task_id}.json`) {
  const dirs = ensureQueueDirs(queueDir);
  const fullPath = path.join(dirs.pending, fileName);
  fs.writeFileSync(fullPath, `${JSON.stringify(card, null, 2)}\n`, "utf8");
  return fullPath;
}

function initTempGitRepo(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const env = cleanGitEnv();
  spawnSync("git", ["init", "-b", "main"], { cwd: dir, encoding: "utf8", env });
  spawnSync("git", ["config", "user.email", "test@example.com"], {
    cwd: dir,
    encoding: "utf8",
    env,
  });
  spawnSync("git", ["config", "user.name", "Queue Test"], { cwd: dir, encoding: "utf8", env });
  fs.mkdirSync(path.join(dir, "apps/admin-web/src/views"), { recursive: true });
  fs.mkdirSync(path.join(dir, "apps/admin-web/tests"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, "apps/admin-web/src/views/helper.mjs"),
    "export function formatBase(v) { return String(v); }\n",
  );
  spawnSync("git", ["add", "."], { cwd: dir, env });
  spawnSync("git", ["commit", "-m", "init"], { cwd: dir, env });
  return { dir, env };
}

test("validate-task-card validates depends_on and priority strictly", () => {
  assert.equal(
    validateTaskCard(makeCard("task-b", { depends_on: ["task-a"], priority: 10 })).ok,
    true,
  );

  const selfDep = validateTaskCard(makeCard("task-self", { depends_on: ["task-self"] }));
  assert.equal(selfDep.ok, false);
  assert.ok(selfDep.errors.some((e) => e.includes("TASK_DEPENDS_ON_SELF")));

  const dupDep = validateTaskCard(makeCard("task-dup", { depends_on: ["task-a", "task-a"] }));
  assert.equal(dupDep.ok, false);
  assert.ok(dupDep.errors.some((e) => e.includes("TASK_DEPENDS_ON_DUPLICATE")));

  const badId = validateTaskCard(makeCard("task-bad", { depends_on: ["../escape"] }));
  assert.equal(badId.ok, false);
  assert.ok(badId.errors.some((e) => e.includes("TASK_DEPENDS_ON_INVALID")));

  const badPriority = validateTaskCard(makeCard("task-prio", { priority: 1.5 }));
  assert.equal(badPriority.ok, false);
  assert.ok(badPriority.errors.some((e) => e.includes("TASK_PRIORITY_INVALID")));
});

test("unattended-queue detects dependency cycles without invoking executor", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_queue_cycle_"));
  const queueDir = path.join(tmpDir, "queue");
  const runsDir = path.join(tmpDir, "runs");
  try {
    writePendingCard(queueDir, makeCard("cycle-a", { depends_on: ["cycle-b"] }));
    writePendingCard(queueDir, makeCard("cycle-b", { depends_on: ["cycle-a"] }));

    const status = inspectQueueStatus({ queueDir });
    assert.equal(status.counts.cycle_detected, 2);
    assert.equal(status.counts.ready, 0);

    let invoked = 0;
    const res = runUnattendedQueue({
      queueDir,
      runsRoot: runsDir,
      executorCmd: "echo noop",
      taskRunner: () => {
        invoked += 1;
        return { ok: true, handoff: { status: "DONE" } };
      },
    });
    assert.equal(invoked, 0);
    assert.equal(res.report.stopped_reason, "NO_READY_TASKS");
    assert.ok(fs.existsSync(res.jsonPath));
    assert.ok(fs.existsSync(res.mdPath));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("unattended-queue defers dependents when upstream is in review and unlocks after mark-merged", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_queue_review_"));
  const queueDir = path.join(tmpDir, "queue");
  const runsDir = path.join(tmpDir, "runs");
  try {
    writePendingCard(queueDir, makeCard("task-foundation", { priority: 10 }));
    writePendingCard(
      queueDir,
      makeCard("task-child", { priority: 20, depends_on: ["task-foundation"] }),
    );
    writePendingCard(queueDir, makeCard("task-independent", { priority: 30 }));
    // Invalid card should move to blocked without stopping other ready tasks
    writePendingCard(queueDir, { version: 1, task_id: "bad-card" }, "bad-card.json");

    const executedIds = [];
    const firstPass = runUnattendedQueue({
      queueDir,
      runsRoot: runsDir,
      executorCmd: "echo fake",
      taskRunner: ({ cardPath }) => {
        const card = JSON.parse(fs.readFileSync(cardPath, "utf8"));
        executedIds.push(card.task_id);
        if (card.task_id === "task-foundation") {
          return {
            ok: true,
            handoff: { status: "READY_FOR_HUMAN_REVIEW", branch: "unattended/task-foundation" },
            handoffPath: path.join(runsDir, "task-foundation/handoff.json"),
          };
        }
        return {
          ok: true,
          handoff: { status: "DONE", branch: null },
          handoffPath: path.join(runsDir, `${card.task_id}/handoff.json`),
        };
      },
    });

    assert.deepEqual(executedIds, ["task-foundation", "task-independent"]);
    assert.equal(firstPass.report.final_counts.review, 1);
    assert.equal(firstPass.report.final_counts.done, 1);
    assert.equal(firstPass.report.final_counts.blocked, 1);
    assert.equal(firstPass.report.final_counts.deferred_dependency, 1);
    assert.equal(firstPass.report.remaining_pending[0].task_id, "task-child");
    assert.ok(firstPass.report.remaining_pending[0].reason.includes("task-foundation(review)"));

    // Human reviews and merges foundation -> mark-merged unlocks child
    const marked = markQueueTaskMerged({ taskId: "task-foundation", queueDir });
    assert.equal(marked.moved_to, "done");

    const secondPass = runUnattendedQueue({
      queueDir,
      runsRoot: runsDir,
      executorCmd: "echo fake",
      taskRunner: ({ cardPath }) => {
        const card = JSON.parse(fs.readFileSync(cardPath, "utf8"));
        executedIds.push(card.task_id);
        return { ok: true, handoff: { status: "DONE", branch: null } };
      },
    });
    assert.deepEqual(executedIds, ["task-foundation", "task-independent", "task-child"]);
    assert.equal(secondPass.report.stopped_reason, "QUEUE_DRAINED");
    assert.equal(secondPass.report.final_counts.done, 3);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("unattended-queue enforces global maxTasks/maxTotalMin budgets and requeue moves blocked back", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_queue_budget_"));
  const queueDir = path.join(tmpDir, "queue");
  const runsDir = path.join(tmpDir, "runs");
  try {
    writePendingCard(queueDir, makeCard("job-1", { priority: 1 }));
    writePendingCard(queueDir, makeCard("job-2", { priority: 2 }));

    const maxTasksRes = runUnattendedQueue({
      queueDir,
      runsRoot: runsDir,
      executorCmd: "echo fake",
      maxTasks: 1,
      taskRunner: () => ({
        ok: false,
        handoff: { status: "BLOCKED", blocker: { kind: "CIRCUIT_BREAKER_SAME_ERROR" } },
      }),
    });
    assert.equal(maxTasksRes.report.stopped_reason, "MAX_TASKS_REACHED");
    assert.equal(maxTasksRes.report.final_counts.blocked, 1);
    assert.equal(maxTasksRes.report.final_counts.pending, 1);

    const requeued = requeueBlockedTask({ taskId: "job-1", queueDir });
    assert.equal(requeued.moved_to, "pending");

    let clockMs = 1_000_000;
    const timeoutRes = runUnattendedQueue({
      queueDir,
      runsRoot: runsDir,
      executorCmd: "echo fake",
      maxTotalMin: 5,
      nowMs: () => {
        const current = clockMs;
        clockMs += 6 * 60_000;
        return current;
      },
      taskRunner: () => ({ ok: true, handoff: { status: "DONE" } }),
    });
    assert.equal(timeoutRes.report.stopped_reason, "MAX_TOTAL_DURATION_REACHED");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("unattended-queue end-to-end executes dependent LOW tasks against real git worktrees and auto-merges sequentially", () => {
  const { dir, env } = initTempGitRepo("pcr_queue_e2e_");
  const queueDir = path.join(dir, ".scratch/tasks");
  const runsDir = path.join(dir, ".agents/harness/runs");
  fs.writeFileSync(path.join(dir, ".gitignore"), ".scratch/\n.agents/harness/runs/\n", "utf8");
  spawnSync("git", ["add", ".gitignore"], { cwd: dir, env });
  spawnSync("git", ["commit", "-m", "ignore scratch"], { cwd: dir, env });

  try {
    // Task 1 adds formatStep1; Task 2 depends on Task 1 and builds formatStep2 using formatStep1
    writePendingCard(
      queueDir,
      makeCard("low-step-1", {
        priority: 10,
        goal: "Add formatStep1 helper and unit test",
      }),
    );
    writePendingCard(
      queueDir,
      makeCard("low-step-2", {
        priority: 20,
        depends_on: ["low-step-1"],
        goal: "Add formatStep2 using formatStep1 and unit test",
      }),
    );

    const executorScript = path.join(dir, ".scratch/mock-executor.mjs");
    fs.mkdirSync(path.dirname(executorScript), { recursive: true });
    fs.writeFileSync(
      executorScript,
      `import fs from 'node:fs';
fs.mkdirSync('apps/admin-web/src/views', { recursive: true });
fs.mkdirSync('apps/admin-web/tests', { recursive: true });
const id = process.env.PCR_TASK_ID;
if (id === 'low-step-1') {
  fs.writeFileSync('apps/admin-web/src/views/step1.mjs', 'export function formatStep1(v) { return "S1:" + v; }\\n');
  fs.writeFileSync('apps/admin-web/tests/step1.test.mjs',
    "import test from 'node:test';\\nimport assert from 'node:assert/strict';\\nimport { formatStep1 } from '../src/views/step1.mjs';\\ntest('step1', () => { assert.equal(formatStep1('ok'), 'S1:ok'); });\\n"
  );
} else if (id === 'low-step-2') {
  fs.writeFileSync('apps/admin-web/src/views/step2.mjs',
    "import { formatStep1 } from './step1.mjs';\\nexport function formatStep2(v) { return formatStep1(v) + ':S2'; }\\n"
  );
  fs.writeFileSync('apps/admin-web/tests/step2.test.mjs',
    "import test from 'node:test';\\nimport assert from 'node:assert/strict';\\nimport { formatStep2 } from '../src/views/step2.mjs';\\ntest('step2', () => { assert.equal(formatStep2('ok'), 'S1:ok:S2'); });\\n"
  );
}
`,
      "utf8",
    );

    const res = runUnattendedQueue({
      repoDir: dir,
      queueDir,
      runsRoot: runsDir,
      executorCmd: `${process.execPath} ${executorScript}`,
    });

    assert.equal(res.report.stopped_reason, "QUEUE_DRAINED");
    assert.equal(res.report.executed.length, 2);
    assert.deepEqual(
      res.report.executed.map((e) => [e.task_id, e.status, e.moved_to]),
      [
        ["low-step-1", "DONE", "done"],
        ["low-step-2", "DONE", "done"],
      ],
    );
    assert.ok(fs.existsSync(path.join(dir, "apps/admin-web/src/views/step1.mjs")));
    assert.ok(fs.existsSync(path.join(dir, "apps/admin-web/src/views/step2.mjs")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
