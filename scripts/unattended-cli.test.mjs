import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  compactHandoffForAgent,
  formatAgyStreamLine,
  formatElapsedMs,
  sanitizeProgressDetail,
  stageUpstreamHandoffs,
} from "./lib/unattended-progress.mjs";
import {
  DEFAULT_BASELINE_SKILLS,
  deriveBaselineSkills,
  mergeCardSkills,
  resolveCardSkills,
  resolveSkillRef,
  writeResolvedSkillsManifest,
} from "./lib/unattended-skills.mjs";
import {
  buildExecutorCommand,
  buildUpstreamHandoffPaths,
  createTaskCardFile,
  deleteTaskCardFile,
  listTaskCards,
  markTaskMergedAndCleanup,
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
    "agy --dangerously-skip-permissions --disable-slash-commands --model 'gemini-pro' --effort 'medium' -p 'Run task'\\''s checks'",
  );

  const agyDefault = buildExecutorCommand({ prompt: "hello" });
  assert.equal(
    agyDefault,
    "agy --dangerously-skip-permissions --disable-slash-commands --model 'gemini-4-neon-high' --effort 'high' -p 'hello'",
  );

  const agyRelaxed = buildExecutorCommand({ prompt: "hello", strictSkills: false });
  assert.equal(
    agyRelaxed,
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
  assert.ok(agyProgress.includes("--wrap 'agy' --repo-root"));
  assert.ok(agyProgress.includes("--output-format stream-json"));
  assert.ok(agyProgress.endsWith("-p 'hello'"));

  const agySilentStage = buildExecutorCommand({
    agent: "agy",
    prompt: "hello",
    progress: false,
    stageHandoffs: true,
  });
  assert.ok(agySilentStage.includes("--silent --"));
  assert.ok(!agySilentStage.includes("--output-format stream-json"));
});

test("upstream_handoffs staging compacts upstream handoff.json into worktree at same relative path", () => {
  const templatePath = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    "../.agents/harness/templates/task-handoff.template.json",
  );
  const template = JSON.parse(fs.readFileSync(templatePath, "utf8"));
  assert.deepEqual(Object.keys(template), [
    "task_id",
    "landed_commit",
    "implementation_choices",
    "public_interfaces",
    "deferred_items",
    "pitfalls",
  ]);

  assert.deepEqual(buildUpstreamHandoffPaths(["dep-a", "dep-b", "dep-a"]), [
    ".agents/harness/runs/dep-a/handoff.json",
    ".agents/harness/runs/dep-b/handoff.json",
  ]);

  // Fallback compaction from legacy runner handoff when agent-report.json is absent
  const legacyCompacted = compactHandoffForAgent({
    task_id: "dep-a",
    status: "DONE",
    merged_sha: "abc1234",
    summary: ["完成了基础封装"],
    changed_files: ["packages/ui/src/index.ts"],
    assumptions: ["暂留过渡依赖"],
    verification_evidence: [{ cmd: "huge log", tail: "noise" }],
    risk: { tier: "CRITICAL", files: [] },
  });
  assert.deepEqual(Object.keys(legacyCompacted ?? {}), [
    "_notice",
    "task_id",
    "landed_commit",
    "implementation_choices",
    "public_interfaces",
    "deferred_items",
    "pitfalls",
  ]);
  assert.equal(legacyCompacted?.task_id, "dep-a");
  assert.equal(legacyCompacted?.landed_commit, "abc1234");
  assert.deepEqual(legacyCompacted?.implementation_choices, ["完成了基础封装"]);
  assert.deepEqual(legacyCompacted?.public_interfaces, ["packages/ui/src/index.ts"]);
  assert.deepEqual(legacyCompacted?.deferred_items, ["暂留过渡依赖"]);
  assert.deepEqual(legacyCompacted?.pitfalls, []);

  // Agent-authored fields in agent-report.json take precedence over runner handoff
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_handoff_stage_"));
  const repoDir = path.join(tmpDir, "repo");
  const wtDir = path.join(tmpDir, "wt");
  fs.mkdirSync(path.join(repoDir, ".agents/harness/runs/dep-a"), { recursive: true });
  fs.mkdirSync(wtDir, { recursive: true });

  try {
    const upstreamPath = path.join(repoDir, ".agents/harness/runs/dep-a/handoff.json");
    const agentReportPath = path.join(repoDir, ".agents/harness/runs/dep-a/agent-report.json");
    const rawUpstream = {
      task_id: "dep-a",
      status: "READY_FOR_HUMAN_REVIEW",
      merged_sha: "cd4c53d",
      summary: ["旧摘要"],
      changed_files: ["packages/ui/src/index.ts"],
      assumptions: ["旧假设"],
      verification_evidence: [{ cmd: "pnpm test", tail: "noise" }],
    };
    const agentAuthored = {
      task_id: "dep-a",
      landed_commit: "cd4c53d",
      implementation_choices: ["采用 PcrUiProvider 单点封装"],
      public_interfaces: ["packages/ui/src/index.ts -> PcrUiProvider"],
      deferred_items: ["暂留 @tanstack/react-table"],
      pitfalls: ["@ant-design/cssinjs 锁定单实例"],
    };
    fs.writeFileSync(upstreamPath, JSON.stringify(rawUpstream, null, 2), "utf8");
    fs.writeFileSync(agentReportPath, JSON.stringify(agentAuthored, null, 2), "utf8");

    const cardPath = path.join(tmpDir, "child.json");
    fs.writeFileSync(
      cardPath,
      JSON.stringify({
        task_id: "child-task",
        depends_on: ["dep-a"],
        upstream_handoffs: [
          ".agents/harness/runs/dep-a/handoff.json",
          "../escape/handoff.json",
          "/etc/passwd",
        ],
      }),
      "utf8",
    );

    // Same repoRoot and worktreeDir must be a no-op to protect main repo original handoff.json
    assert.deepEqual(
      stageUpstreamHandoffs({ cardPath, repoRoot: repoDir, worktreeDir: repoDir }),
      [],
    );

    const staged = stageUpstreamHandoffs({ cardPath, repoRoot: repoDir, worktreeDir: wtDir });
    assert.deepEqual(staged, [".agents/harness/runs/dep-a/handoff.json"]);

    const stagedObj = JSON.parse(
      fs.readFileSync(path.join(wtDir, ".agents/harness/runs/dep-a/handoff.json"), "utf8"),
    );
    assert.equal(stagedObj.task_id, "dep-a");
    assert.equal(stagedObj.landed_commit, "cd4c53d");
    assert.deepEqual(stagedObj.implementation_choices, ["采用 PcrUiProvider 单点封装"]);
    assert.deepEqual(stagedObj.public_interfaces, ["packages/ui/src/index.ts -> PcrUiProvider"]);
    assert.deepEqual(stagedObj.deferred_items, ["暂留 @tanstack/react-table"]);
    assert.deepEqual(stagedObj.pitfalls, ["@ant-design/cssinjs 锁定单实例"]);
    assert.equal("verification_evidence" in stagedObj, false);

    // Original main repo handoff remains untouched
    const originalObj = JSON.parse(fs.readFileSync(upstreamPath, "utf8"));
    assert.equal(originalObj.verification_evidence.length, 1);

    // End-to-end --wrap check from inside worktree reading relative path directly
    const wrapRead = spawnSync(
      process.execPath,
      [
        PROGRESS_HELPER,
        "--wrap",
        "codex",
        "--repo-root",
        repoDir,
        "--silent",
        "--",
        process.execPath,
        "-e",
        'const fs=require("node:fs"); console.log(JSON.parse(fs.readFileSync(".agents/harness/runs/dep-a/handoff.json","utf8")).pitfalls[0]);',
      ],
      {
        cwd: wtDir,
        encoding: "utf8",
        env: { ...process.env, PCR_TASK_CARD: cardPath, PCR_WORKTREE_DIR: wtDir },
      },
    );
    assert.equal(wrapRead.status, 0);
    assert.equal(wrapRead.stdout.trim(), "@ant-design/cssinjs 锁定单实例");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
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

    await new Promise((resolve) => setTimeout(resolve, 600));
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

test("unattended-skills resolves priority tiers, disambiguates plugins, derives baselines, and fails fast on missing skills", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_skills_resolver_"));
  const roots = {
    workspaceDir: path.join(tmpDir, "ws"),
    userAgentsDir: path.join(tmpDir, "user-agents"),
    geminiSkillsDir: path.join(tmpDir, "gemini-skills"),
    geminiPluginsDir: path.join(tmpDir, "gemini-plugins"),
  };
  const touchSkill = (dir, content = "# skill\n") => {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, "SKILL.md");
    fs.writeFileSync(file, content, "utf8");
    return path.resolve(file);
  };

  try {
    const wsTdd = touchSkill(path.join(roots.workspaceDir, "worker-tdd-loop"));
    touchSkill(path.join(roots.userAgentsDir, "worker-tdd-loop"));
    const userDebug = touchSkill(path.join(roots.userAgentsDir, "systematic-debugging"));
    const globalReact = touchSkill(path.join(roots.geminiSkillsDir, "vercel-react-best-practices"));
    const superTdd = touchSkill(
      path.join(roots.geminiPluginsDir, "superpowers/skills/test-driven-development"),
    );
    const refDir = path.join(
      roots.geminiPluginsDir,
      "superpowers/skills/test-driven-development/references",
    );
    fs.mkdirSync(refDir, { recursive: true });
    fs.writeFileSync(path.join(refDir, "guide.md"), "ref content\n", "utf8");
    const genCred = touchSkill(path.join(roots.geminiPluginsDir, "genomics/skills/credentials"));
    touchSkill(path.join(roots.geminiPluginsDir, "lit/skills/credentials"));

    // Priority: workspace beats user-agents
    const hitWs = resolveSkillRef("worker-tdd-loop", { searchRoots: roots });
    assert.equal(hitWs.ok, true);
    assert.equal(hitWs.entry.source, "workspace");
    assert.equal(hitWs.entry.skill_md_path, wsTdd);

    // User-agents & gemini-global tiers
    assert.equal(
      resolveSkillRef("systematic-debugging", { searchRoots: roots }).entry.skill_md_path,
      userDebug,
    );
    assert.equal(
      resolveSkillRef("vercel-react-best-practices", { searchRoots: roots }).entry.skill_md_path,
      globalReact,
    );

    // Qualified plugin reference works and keeps original directory for references/
    const hitPlugin = resolveSkillRef("superpowers/test-driven-development", {
      searchRoots: roots,
    });
    assert.equal(hitPlugin.ok, true);
    assert.equal(hitPlugin.entry.skill_md_path, superTdd);
    assert.equal(
      fs.existsSync(path.join(path.dirname(hitPlugin.entry.skill_md_path), "references/guide.md")),
      true,
    );

    // Ambiguous short name across multiple plugins fails until disambiguated
    const ambig = resolveSkillRef("credentials", { searchRoots: roots });
    assert.equal(ambig.ok, false);
    assert.match(ambig.error, /SKILL_AMBIGUOUS/);
    assert.match(ambig.error, /genomics\/credentials/);
    const disambig = resolveSkillRef("genomics/credentials", { searchRoots: roots });
    assert.equal(disambig.ok, true);
    assert.equal(disambig.entry.skill_md_path, genCred);

    // Missing and invalid names rejected
    assert.match(
      resolveSkillRef("non-existent-skill", { searchRoots: roots }).error,
      /SKILL_NOT_FOUND/,
    );
    assert.match(resolveSkillRef("../escape", { searchRoots: roots }).error, /SKILL_NAME_INVALID/);

    // Baseline routing
    assert.deepEqual(deriveBaselineSkills(["apps/admin-web/src/"]), DEFAULT_BASELINE_SKILLS);
    assert.deepEqual(deriveBaselineSkills(["ios/App/Features/"]), [
      "superpowers/test-driven-development",
      "worker-tdd-loop",
      "write-swift",
    ]);
    assert.deepEqual(
      mergeCardSkills({
        allowedWritePaths: ["ios/App/"],
        explicitSkills: ["systematic-debugging", "write-swift"],
      }),
      [
        "superpowers/test-driven-development",
        "worker-tdd-loop",
        "write-swift",
        "systematic-debugging",
      ],
    );

    // Duplicate detection in resolveCardSkills
    const dupVerdict = resolveCardSkills(["worker-tdd-loop", "worker-tdd-loop"], {
      searchRoots: roots,
    });
    assert.equal(dupVerdict.ok, false);
    assert.match(dupVerdict.errors[0], /TASK_SKILLS_DUPLICATE/);

    // writeResolvedSkillsManifest generates manifest JSON & fails fast on missing skill
    const runDir = path.join(tmpDir, "run");
    const goodCardPath = path.join(tmpDir, "good-card.json");
    fs.writeFileSync(
      goodCardPath,
      JSON.stringify({
        task_id: "skill-demo",
        skills: ["superpowers/test-driven-development", "worker-tdd-loop"],
      }),
      "utf8",
    );
    const written = writeResolvedSkillsManifest({
      cardPath: goodCardPath,
      runDir,
      searchRoots: roots,
    });
    assert.equal(written.ok, true);
    assert.ok(written.manifestPath && fs.existsSync(written.manifestPath));
    const manifest = JSON.parse(fs.readFileSync(written.manifestPath, "utf8"));
    assert.equal(manifest.skills.length, 2);
    assert.equal(manifest.skills[0].skill_md_path, superTdd);

    const badCardPath = path.join(tmpDir, "bad-card.json");
    fs.writeFileSync(
      badCardPath,
      JSON.stringify({ task_id: "bad-skill", skills: ["does-not-exist"] }),
      "utf8",
    );
    const failed = writeResolvedSkillsManifest({
      cardPath: badCardPath,
      runDir,
      searchRoots: roots,
    });
    assert.equal(failed.ok, false);
    assert.match(failed.errors[0], /SKILL_NOT_FOUND/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("unattended-progress --wrap resolves skills manifest into PCR_RESOLVED_SKILLS_PATH and fails fast on missing skill", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_wrap_skills_"));
  const runDir = path.join(tmpDir, "run");
  const goodCard = path.join(tmpDir, "good.json");
  const badCard = path.join(tmpDir, "bad.json");
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

  try {
    fs.writeFileSync(
      goodCard,
      JSON.stringify({ task_id: "wrap-good", skills: ["worker-tdd-loop"] }),
      "utf8",
    );
    const okRes = spawnSync(
      process.execPath,
      [
        PROGRESS_HELPER,
        "--wrap",
        "codex",
        "--repo-root",
        repoRoot,
        "--silent",
        "--",
        process.execPath,
        "-e",
        'const fs=require("node:fs"); const m=JSON.parse(fs.readFileSync(process.env.PCR_RESOLVED_SKILLS_PATH,"utf8")); console.log(m.skills[0].name);',
      ],
      {
        cwd: tmpDir,
        encoding: "utf8",
        env: { ...process.env, PCR_TASK_CARD: goodCard, PCR_RUN_DIR: runDir },
      },
    );
    assert.equal(okRes.status, 0);
    assert.equal(okRes.stdout.trim(), "worker-tdd-loop");

    fs.writeFileSync(
      badCard,
      JSON.stringify({ task_id: "wrap-bad", skills: ["definitely-missing-skill-xyz"] }),
      "utf8",
    );
    const badRes = spawnSync(
      process.execPath,
      [
        PROGRESS_HELPER,
        "--wrap",
        "codex",
        "--repo-root",
        repoRoot,
        "--silent",
        "--",
        process.execPath,
        "-e",
        'console.log("SHOULD_NOT_RUN");',
      ],
      {
        cwd: tmpDir,
        encoding: "utf8",
        env: { ...process.env, PCR_TASK_CARD: badCard, PCR_RUN_DIR: runDir },
      },
    );
    assert.equal(badRes.status, 2);
    assert.ok(!badRes.stdout.includes("SHOULD_NOT_RUN"));
    assert.match(badRes.stderr, /SKILL_NOT_FOUND/);
  } finally {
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
    assert.deepEqual(baseCreated.card.skills, DEFAULT_BASELINE_SKILLS);

    assert.throws(
      () =>
        createTaskCardFile({
          queueDir,
          id: "illegal-skill",
          goal: "Attempt to bind nonexistent skill",
          paths: "apps/admin-web/src/views/",
          cmd: "echo ok",
          skills: "definitely-missing-skill-xyz",
        }),
      /SKILL_NOT_FOUND/,
    );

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
    assert.deepEqual(shown.card.upstream_handoffs, [".agents/harness/runs/crud-base/handoff.json"]);

    // Update
    const updated = updateTaskCardFile({
      queueDir,
      id: "crud-child",
      patch: { priority: "5", goal: "Updated child goal description", dependsOn: "" },
    });
    assert.equal(updated.card.priority, 5);
    assert.equal(updated.card.goal, "Updated child goal description");
    assert.deepEqual(updated.card.depends_on, []);
    assert.deepEqual(updated.card.upstream_handoffs, []);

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

test("markTaskMergedAndCleanup safely deletes merged unattended branch and retains unmerged branch", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_task_merged_cleanup_"));
  const repoDir = path.join(tmpDir, "repo");
  const queueDir = path.join(tmpDir, "tasks");
  const reviewDir = path.join(queueDir, "review");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.mkdirSync(reviewDir, { recursive: true });

  const git = (args) => {
    const res = spawnSync("git", args, { cwd: repoDir, encoding: "utf8" });
    assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr}`);
    return res.stdout.trim();
  };

  try {
    git(["init", "-b", "main"]);
    git(["config", "user.email", "test@example.com"]);
    git(["config", "user.name", "Test User"]);
    fs.writeFileSync(path.join(repoDir, "README.md"), "base\n", "utf8");
    git(["add", "README.md"]);
    git(["commit", "-m", "chore: init"]);

    // Case 1: merged branch is safely deleted
    git(["checkout", "-b", "unattended/task-merged-ok"]);
    fs.writeFileSync(path.join(repoDir, "a.txt"), "ok\n", "utf8");
    git(["add", "a.txt"]);
    git(["commit", "-m", "feat: merged work"]);
    git(["checkout", "main"]);
    git(["merge", "--no-ff", "unattended/task-merged-ok", "-m", "merge ok"]);
    fs.writeFileSync(
      path.join(reviewDir, "task-merged-ok.json"),
      JSON.stringify({ task_id: "task-merged-ok" }),
      "utf8",
    );

    const resOk = markTaskMergedAndCleanup({ repoDir, queueDir, taskId: "task-merged-ok" });
    assert.equal(resOk.moved_to, "done");
    assert.equal(resOk.branch, "unattended/task-merged-ok");
    assert.equal(resOk.branch_deleted, true);
    assert.equal(resOk.branch_cleanup_note, "deleted");
    assert.equal(git(["branch", "--list", "unattended/task-merged-ok"]), "");

    // Case 2: unmerged branch is safely retained with warning
    git(["checkout", "-b", "unattended/task-unmerged"]);
    fs.writeFileSync(path.join(repoDir, "b.txt"), "unmerged\n", "utf8");
    git(["add", "b.txt"]);
    git(["commit", "-m", "feat: unmerged work"]);
    git(["checkout", "main"]);
    fs.writeFileSync(
      path.join(reviewDir, "task-unmerged.json"),
      JSON.stringify({ task_id: "task-unmerged" }),
      "utf8",
    );

    const resKeep = markTaskMergedAndCleanup({ repoDir, queueDir, taskId: "task-unmerged" });
    assert.equal(resKeep.moved_to, "done");
    assert.equal(resKeep.branch_deleted, false);
    assert.equal(resKeep.branch_cleanup_note, "retained_unmerged");
    assert.ok(typeof resKeep.branch_cleanup_warning === "string");
    assert.ok(git(["branch", "--list", "unattended/task-unmerged"]).includes("task-unmerged"));

    // Case 3: missing branch succeeds cleanly without error
    fs.writeFileSync(
      path.join(reviewDir, "task-no-branch.json"),
      JSON.stringify({ task_id: "task-no-branch" }),
      "utf8",
    );
    const resMissing = markTaskMergedAndCleanup({ repoDir, queueDir, taskId: "task-no-branch" });
    assert.equal(resMissing.moved_to, "done");
    assert.equal(resMissing.branch_deleted, false);
    assert.equal(resMissing.branch_cleanup_note, "not_found");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
