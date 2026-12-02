import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  formatAgyStreamLine,
  formatElapsedMs,
  sanitizeProgressDetail,
} from "./lib/unattended-progress.mjs";
import {
  buildExecutorCommand,
  createTaskCardFile,
  deleteTaskCardFile,
  listTaskCards,
  parseAcceptanceCriteriaInput,
  showTaskCard,
  updateTaskCardFile,
  validateQueueCards,
} from "./unattended.mjs";

const PROGRESS_HELPER = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "lib/unattended-progress.mjs",
);

test("buildExecutorCommand builds headless commands for agy, claude, codex, and gemini safely", () => {
  const agyCmd = buildExecutorCommand({
    agent: "agy",
    model: "gemini-pro",
    effort: "medium",
    prompt: "Run task's checks",
  });
  assert.equal(
    agyCmd,
    "agy --dangerously-skip-permissions --model 'gemini-pro' --effort 'medium' -p 'Run task'\\''s checks'",
  );

  const agyDefault = buildExecutorCommand({ prompt: "hello" });
  assert.equal(
    agyDefault,
    "agy --dangerously-skip-permissions --model 'gemini-4-neon-high' --effort 'high' -p 'hello'",
  );

  const claudeCmd = buildExecutorCommand({ agent: "claude", prompt: "hello" });
  assert.equal(claudeCmd, "claude -p --permission-mode bypassPermissions --model 'sonnet' 'hello'");

  const codexCmd = buildExecutorCommand({ agent: "codex", model: "gpt-5", prompt: "hello" });
  assert.equal(codexCmd, "codex exec --sandbox workspace-write -m 'gpt-5' 'hello'");

  const geminiCmd = buildExecutorCommand({
    agent: "gemini",
    model: "gemini-2.5-pro",
    prompt: "hello",
  });
  assert.equal(geminiCmd, "gemini --approval-mode yolo -m 'gemini-2.5-pro' -p 'hello'");

  assert.throws(() => buildExecutorCommand({ agent: "unknown-agent" }), /UNSUPPORTED_AGENT/);

  const agyProgress = buildExecutorCommand({ agent: "agy", prompt: "hello", progress: true });
  assert.ok(agyProgress.includes("--wrap 'agy' --"));
  assert.ok(agyProgress.includes("--output-format stream-json"));
  assert.ok(agyProgress.endsWith("-p 'hello'"));
});

test("unattended-progress formats agy stream-json events and redacts secrets", () => {
  assert.equal(formatElapsedMs(65_400), "01m05s");
  assert.equal(
    sanitizeProgressDetail("curl -H authorization=secret123 --token=abc123"),
    "curl -H authorization=[REDACTED] --token=[REDACTED]",
  );

  assert.deepEqual(
    formatAgyStreamLine(JSON.stringify({ event: "init", init: { model: "gemini-4-neon-high" } })),
    { text: "[init] 会话已启动 (model=gemini-4-neon-high)", finalResponse: null },
  );
  assert.deepEqual(
    formatAgyStreamLine(
      JSON.stringify({
        event: "step_update",
        step_update: {
          state: "ACTIVE",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: { parameters: { CommandLine: "pnpm install --token=topsecret" } },
        },
      }),
    ),
    { text: "[tool] run_command: pnpm install --token=[REDACTED]", finalResponse: null },
  );
  assert.deepEqual(
    formatAgyStreamLine(
      JSON.stringify({
        event: "step_update",
        step_update: {
          state: "DONE",
          step_type: "tool",
          tool_name: "run_command",
          duration_seconds: 1.24,
        },
      }),
    ),
    { text: "[done] run_command (1.2s)", finalResponse: null },
  );
  assert.deepEqual(
    formatAgyStreamLine(
      JSON.stringify({
        event: "result",
        result: { status: "SUCCESS", response: "OK\n", duration_seconds: 12.5, num_turns: 2 },
      }),
    ),
    { text: "[result] status=SUCCESS (12.5s, turns=2)", finalResponse: "OK\n" },
  );
  assert.equal(
    formatAgyStreamLine(
      JSON.stringify({
        event: "step_update",
        step_update: { state: "DONE", step_type: "user_input" },
      }),
    ),
    null,
  );
});

test("unattended-progress --wrap and --watch stream live events, heartbeat, live.log, and exit codes", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_progress_test_"));
  const progressFile = path.join(tmpDir, "progress.log");
  const runDir = path.join(tmpDir, "run");
  fs.writeFileSync(progressFile, "", "utf8");

  const watcherChunks = [];
  const watcher = spawn(
    process.execPath,
    [
      PROGRESS_HELPER,
      "--watch",
      progressFile,
      "--parent-pid",
      String(process.pid),
      "--heartbeat-ms",
      "120",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  watcher.stderr.setEncoding("utf8");
  watcher.stderr.on("data", (chunk) => watcherChunks.push(chunk));

  try {
    const fakeAgyScript = [
      'console.log(JSON.stringify({ event: "init", init: { model: "gemini-4-neon-high" } }));',
      'console.log(JSON.stringify({ event: "step_update", step_update: { state: "ACTIVE", step_type: "tool", tool_name: "view_file", tool_info: { parameters: { AbsolutePath: "/tmp/demo.tsx" } } } }));',
      "setTimeout(() => {",
      '  console.log(JSON.stringify({ event: "step_update", step_update: { state: "DONE", step_type: "tool", tool_name: "view_file", duration_seconds: 0.4 } }));',
      '  console.log(JSON.stringify({ event: "result", result: { status: "SUCCESS", response: "FINAL_OK", duration_seconds: 0.8, num_turns: 1 } }));',
      "}, 280);",
    ].join("\n");

    const wrapRes = spawnSync(
      process.execPath,
      [PROGRESS_HELPER, "--wrap", "agy", "--", process.execPath, "-e", fakeAgyScript],
      {
        encoding: "utf8",
        env: {
          ...process.env,
          PCR_PROGRESS_FILE: progressFile,
          PCR_RUN_DIR: runDir,
          PCR_TASK_ID: "demo-task",
          PCR_ATTEMPT_NUM: "1",
        },
      },
    );
    assert.equal(wrapRes.status, 0);
    assert.equal(wrapRes.stdout.trim(), "FINAL_OK");

    const liveLog = fs.readFileSync(path.join(runDir, "live.log"), "utf8");
    assert.ok(liveLog.includes("[demo-task#1] [init] 会话已启动"));
    assert.ok(liveLog.includes("[demo-task#1] [tool] view_file: demo.tsx"));
    assert.ok(liveLog.includes("[demo-task#1] [result] status=SUCCESS"));

    const failRes = spawnSync(
      process.execPath,
      [
        PROGRESS_HELPER,
        "--wrap",
        "agy",
        "--",
        process.execPath,
        "-e",
        'console.error("BOOM_ERR"); process.exit(2);',
      ],
      {
        encoding: "utf8",
        env: { ...process.env, PCR_PROGRESS_FILE: progressFile, PCR_RUN_DIR: runDir },
      },
    );
    assert.equal(failRes.status, 2);
    assert.ok(failRes.stderr.includes("BOOM_ERR"));

    await new Promise((resolve) => setTimeout(resolve, 350));
    watcher.kill("SIGTERM");
    await new Promise((resolve) => watcher.once("exit", resolve));

    const watcherOut = watcherChunks.join("");
    assert.ok(watcherOut.includes("[unattended] 无人值守任务已启动"));
    assert.ok(watcherOut.includes("[tool] view_file: demo.tsx"));
    assert.ok(watcherOut.includes("[heartbeat] 运行中"));
  } finally {
    try {
      watcher.kill("SIGKILL");
    } catch {
      // Watcher already exited cleanly.
    }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("parseAcceptanceCriteriaInput handles explicit IDs and auto-numbering", () => {
  assert.deepEqual(parseAcceptanceCriteriaInput("AC-1:按钮可点;AC-2:无英文字符"), [
    { id: "AC-1", description: "按钮可点" },
    { id: "AC-2", description: "无英文字符" },
  ]);
  assert.deepEqual(parseAcceptanceCriteriaInput("首条验收标准;次条验收标准"), [
    { id: "AC-1", description: "首条验收标准" },
    { id: "AC-2", description: "次条验收标准" },
  ]);
});

test("task CRUD lifecycle creates, reads, updates, validates, and deletes cards while rejecting invalid inputs", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_task_crud_"));
  const queueDir = path.join(tmpDir, "tasks");
  try {
    // Reject protected referee path on create
    assert.throws(
      () =>
        createTaskCardFile({
          queueDir,
          id: "illegal-referee",
          goal: "Attempt to modify protected referee script",
          paths: "scripts/harness/",
          cmd: "echo ok",
        }),
      /TASK_CARD_INVALID/,
    );

    // Create two valid cards with dependency
    const baseCreated = createTaskCardFile({
      queueDir,
      id: "crud-base",
      goal: "Add base view component helper",
      paths: "apps/admin-web/src/views/,apps/admin-web/tests/",
      cmd: "pnpm --filter @pcr/admin-web run test",
      priority: 10,
      ac: "AC-1:组件可正常渲染;AC-2:单测通过",
    });
    assert.equal(baseCreated.bucket, "pending");
    assert.equal(baseCreated.card.acceptance_criteria.length, 2);

    createTaskCardFile({
      queueDir,
      id: "crud-child",
      goal: "Adopt base helper in secondary view",
      paths: "apps/admin-web/src/views/",
      cmd: "pnpm --filter @pcr/admin-web run test",
      priority: 20,
      dependsOn: "crud-base",
    });

    // Reject duplicate task_id
    assert.throws(
      () =>
        createTaskCardFile({
          queueDir,
          id: "crud-base",
          goal: "Duplicate card",
          paths: "apps/admin-web/src/views/",
          cmd: "echo ok",
        }),
      /TASK_ALREADY_EXISTS/,
    );

    // List & Show
    const listed = listTaskCards({ queueDir });
    assert.equal(listed.counts.pending, 2);
    assert.equal(listed.counts.ready, 1);
    assert.equal(listed.counts.deferred_dependency, 1);

    const shown = showTaskCard({ queueDir, id: "crud-child" });
    assert.equal(shown.bucket, "pending");
    assert.deepEqual(shown.card.depends_on, ["crud-base"]);

    // Update
    const updated = updateTaskCardFile({
      queueDir,
      id: "crud-child",
      patch: { priority: "5", goal: "Updated child goal description", dependsOn: "" },
    });
    assert.equal(updated.card.priority, 5);
    assert.equal(updated.card.goal, "Updated child goal description");
    assert.deepEqual(updated.card.depends_on, []);

    // Validate all pending cards
    const validation = validateQueueCards({ queueDir });
    assert.equal(validation.ok, true);
    assert.equal(validation.results.length, 2);

    // Delete
    const deleted = deleteTaskCardFile({ queueDir, id: "crud-child" });
    assert.equal(deleted.deleted_from, "pending");
    assert.throws(() => showTaskCard({ queueDir, id: "crud-child" }), /TASK_NOT_FOUND/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
