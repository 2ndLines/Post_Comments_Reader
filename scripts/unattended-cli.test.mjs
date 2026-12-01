import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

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

test("buildExecutorCommand builds headless commands for agy, claude, codex, and gemini safely", () => {
  const agyCmd = buildExecutorCommand({
    agent: "agy",
    model: "gemini-pro",
    effort: "high",
    prompt: "Run task's checks",
  });
  assert.ok(agyCmd.startsWith("agy -p --dangerously-skip-permissions"));
  assert.ok(agyCmd.includes("--model 'gemini-pro'"));
  assert.ok(agyCmd.includes("--effort 'high'"));
  assert.ok(agyCmd.includes("'Run task'\\''s checks'"));

  const agyDefault = buildExecutorCommand({ agent: "agy", prompt: "hello" });
  assert.equal(agyDefault, "agy -p --dangerously-skip-permissions 'hello'");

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
