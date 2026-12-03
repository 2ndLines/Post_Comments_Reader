#!/usr/bin/env node
/**
 * Friendly CLI wrapper for Unattended Execution (agy / claude / codex / gemini)
 * and Task Card CRUD (`pending` / `review` / `blocked` / `done`).
 *
 * Keeps long headless prompts and agent-specific CLI flags hidden behind short
 * `make unattended-*` and `pnpm task <subcommand>` commands while delegating execution and
 * safety enforcement to the referee-protected `scripts/harness/*` engine.
 */
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ensureQueueDirs,
  inspectQueueStatus,
  markQueueTaskMerged,
  requeueBlockedTask,
  runUnattendedQueue,
} from "./harness/unattended-queue.mjs";
import { runUnattendedTask } from "./harness/unattended-runner.mjs";
import { validateTaskCard } from "./harness/validate-task-card.mjs";
import { inferRoleForPaths, synthesizeTaskRole } from "./lib/role-resolver.mjs";
import { mergeCardSkills } from "./lib/unattended-skills.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PROGRESS_HELPER_PATH = path.join(ROOT, "scripts/lib/unattended-progress.mjs");
const DEFAULT_QUEUE_REL = ".scratch/tasks";
const DEFAULT_AGENT = "agy";
const DEFAULT_AGY_MODEL = "gemini-4-neon-high";
const DEFAULT_AGY_EFFORT = "high";
const SUPPORTED_AGENTS = new Set(["agy", "claude", "codex", "gemini"]);
const QUEUE_BUCKETS = ["pending", "review", "blocked", "done"];

export function shellQuoteSingle(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function buildUnattendedPrompt() {
  return [
    "严格遵循 .agents/specs/UNATTENDED_PROTOCOL.md 与 .agents/specs/DEFINITION_OF_DONE.md 执行本次无人值守任务。",
    "1. 读取环境变量 PCR_TASK_CARD 指向的任务卡、PCR_ROLE_CONFIG_PATH 指向的本次生效角色定义（严格遵循其 out_of_scope、canonical_entrypoints、playbook 与 escalation_rules），以及 locked_contracts 列表中的全部规格与 ADR；",
    "2. 若环境变量 PCR_RESOLVED_SKILLS_PATH 指向的文件存在，先读取该清单中全部 skill_md_path 对应的 SKILL.md 并遵循其非交互工程步骤（忽略向用户提问澄清或要求人工看图确认的交互步骤；遇规格空白按协议写 status=NEEDS_HUMAN 并停止）；",
    "3. 若任务卡包含 upstream_handoffs 且对应相对路径文件存在于当前工作副本，先读取这些上游 handoff.json 了解既有实现方式、过渡假设与避坑提示（若与当前工作区真实代码或 locked_contracts 冲突，一律以真实代码与锁定契约为准）；",
    "4. 若 PCR_LAST_FAILURE_PATH 指向的文件存在，先阅读上次失败日志定位根因；",
    "5. 新 worktree 初始不含 node_modules，需要运行 pnpm/vitest/tsc 前请先执行 pnpm install；",
    "6. 仅在 allowed_write_paths 内实施变更并补齐覆盖全部 acceptance_criteria 的自动化测试；",
    "7. 完成后严格参照 .agents/harness/templates/task-handoff.template.json 将面向下游 Agent 的交接 JSON（task_id、landed_commit、implementation_choices、public_interfaces、deferred_items、pitfalls，同时附 status、summary、assumptions 供外部调度器读取）写入 PCR_AGENT_REPORT_PATH；遇规格冲突、契约缺失（CONTRACT_GAP）或需求空白立即写 status=NEEDS_HUMAN 与 blocker 并停止。",
  ].join(" ");
}

function appendOptionalFlag(parts, flag, value) {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (trimmed.length > 0) {
    parts.push(flag, shellQuoteSingle(trimmed));
  }
}

function wrapCommandWithHelper(
  agent,
  rawCommand,
  { repoDir = ROOT, effort = "", silent = false } = {},
) {
  const parts = [
    "node",
    shellQuoteSingle(PROGRESS_HELPER_PATH),
    "--wrap",
    shellQuoteSingle(agent),
    "--repo-root",
    shellQuoteSingle(path.resolve(repoDir)),
  ];
  appendOptionalFlag(parts, "--effort", effort);
  if (silent) {
    parts.push("--silent");
  }
  parts.push("--", rawCommand);
  return parts.join(" ");
}

function buildRawAgentCommand(normalized, { model, effort, quotedPrompt, progress, strictSkills }) {
  if (normalized === "agy") {
    const parts = ["agy", "--dangerously-skip-permissions"];
    if (strictSkills) {
      parts.push("--disable-slash-commands");
    }
    appendOptionalFlag(parts, "--model", model || DEFAULT_AGY_MODEL);
    appendOptionalFlag(parts, "--effort", effort || DEFAULT_AGY_EFFORT);
    if (progress) {
      parts.push("--output-format", "stream-json");
    }
    parts.push("-p", quotedPrompt);
    return parts.join(" ");
  }
  if (normalized === "claude") {
    const parts = ["claude", "-p", "--permission-mode", "bypassPermissions"];
    appendOptionalFlag(parts, "--model", model || "sonnet");
    parts.push(quotedPrompt);
    return parts.join(" ");
  }
  if (normalized === "codex") {
    const parts = ["codex", "exec", "--sandbox", "workspace-write"];
    appendOptionalFlag(parts, "-m", model);
    parts.push(quotedPrompt);
    return parts.join(" ");
  }
  const parts = ["gemini", "--approval-mode", "yolo"];
  appendOptionalFlag(parts, "-m", model);
  parts.push("-p", quotedPrompt);
  return parts.join(" ");
}

export function buildExecutorCommand({
  agent = DEFAULT_AGENT,
  model = "",
  effort = "",
  prompt = buildUnattendedPrompt(),
  progress = false,
  stageHandoffs = false,
  strictSkills = true,
  repoDir = ROOT,
} = {}) {
  const normalized = String(agent || DEFAULT_AGENT)
    .trim()
    .toLowerCase();
  if (!SUPPORTED_AGENTS.has(normalized)) {
    throw new Error(
      `UNSUPPORTED_AGENT: "${agent}" (expected one of: ${[...SUPPORTED_AGENTS].join(", ")})`,
    );
  }
  const rawCommand = buildRawAgentCommand(normalized, {
    model,
    effort,
    quotedPrompt: shellQuoteSingle(prompt),
    progress,
    strictSkills,
  });
  if (progress || stageHandoffs) {
    const effectiveEffort = normalized === "agy" ? effort || DEFAULT_AGY_EFFORT : effort;
    return wrapCommandWithHelper(normalized, rawCommand, {
      repoDir,
      effort: effectiveEffort,
      silent: !progress,
    });
  }
  return rawCommand;
}

function splitCsv(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) return [];
  return raw
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
}

export function parseAcceptanceCriteriaInput(raw) {
  if (typeof raw !== "string" || raw.trim().length === 0) return [];
  return raw
    .split(";")
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry, idx) => {
      const sep = entry.indexOf(":");
      if (sep > 0) {
        const id = entry.slice(0, sep).trim();
        const description = entry.slice(sep + 1).trim();
        if (id.length > 0 && description.length > 0) {
          return { id, description };
        }
      }
      return { id: `AC-${idx + 1}`, description: entry };
    });
}

function readJsonOptional(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    // Malformed JSON still matches by filename so user can inspect or delete it.
    return null;
  }
}

function scanBucketMatches(bucket, dir, taskId) {
  if (!dir || !fs.existsSync(dir)) return [];
  const hits = [];
  for (const fileName of fs.readdirSync(dir).filter((f) => f.endsWith(".json"))) {
    const filePath = path.join(dir, fileName);
    const parsed = readJsonOptional(filePath);
    if (path.basename(fileName, ".json") === taskId || parsed?.task_id === taskId) {
      hits.push({ bucket, fileName, filePath, card: parsed });
    }
  }
  return hits;
}

function findCardAcrossBuckets(queueDir, taskId, explicitBucket = null) {
  const dirs = ensureQueueDirs(queueDir);
  const buckets = explicitBucket ? [explicitBucket] : QUEUE_BUCKETS;
  return buckets.flatMap((bucket) => scanBucketMatches(bucket, dirs[bucket], taskId));
}

function parseOptionalInt(raw, label) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return undefined;
  const num = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isSafeInteger(num)) {
    throw new Error(`INVALID_INTEGER: ${label} must be an integer (got "${String(raw)}")`);
  }
  return num;
}

function buildAcceptanceCommandList(rawCmds) {
  const list = Array.isArray(rawCmds)
    ? rawCmds
    : String(rawCmds || "")
        .split(";;")
        .map((s) => s.trim())
        .filter(Boolean);
  return list.map((cmd, idx) => ({
    label: `Acceptance Check ${idx + 1}`,
    cmd,
    expect_exit: 0,
  }));
}

function normalizeStringList(raw) {
  return Array.isArray(raw) ? raw : splitCsv(raw);
}

export function buildUpstreamHandoffPaths(dependsOn) {
  const list = normalizeStringList(dependsOn);
  const paths = [];
  for (const depId of list) {
    const candidate = `.agents/harness/runs/${depId}/handoff.json`;
    if (!paths.includes(candidate)) {
      paths.push(candidate);
    }
  }
  return paths;
}

function resolveCardRoleField(explicitRole, writePaths, repoDir) {
  const trimmed = typeof explicitRole === "string" ? explicitRole.trim().toLowerCase() : "";
  if (trimmed) return trimmed;
  return writePaths.length > 0 ? inferRoleForPaths(writePaths, { repoDir }) : "architect";
}

function buildNewCardObject(taskId, opts, repoDir = ROOT) {
  const dependsOn = normalizeStringList(opts.dependsOn);
  const allowedWritePaths = normalizeStringList(opts.paths);
  const explicitSkills = normalizeStringList(opts.skills);
  const role = resolveCardRoleField(opts.role, allowedWritePaths, repoDir);
  const card = {
    version: 1,
    task_id: taskId,
    role,
    type: String(opts.type || "maintenance").trim(),
    priority: parseOptionalInt(opts.priority, "priority") ?? 100,
    goal: String(opts.goal ?? "").trim(),
    allowed_write_paths: allowedWritePaths,
    locked_contracts: normalizeStringList(opts.contracts),
    depends_on: dependsOn,
    upstream_handoffs: buildUpstreamHandoffPaths(dependsOn),
    skills: mergeCardSkills({ allowedWritePaths, explicitSkills }),
    acceptance_criteria: Array.isArray(opts.ac) ? opts.ac : parseAcceptanceCriteriaInput(opts.ac),
    acceptance_commands: buildAcceptanceCommandList(opts.cmd),
    budgets: {
      max_duration_min: parseOptionalInt(opts.maxDurationMin, "max_duration_min") ?? 30,
      max_same_error_retries:
        parseOptionalInt(opts.maxSameErrorRetries, "max_same_error_retries") ?? 3,
      max_non_test_files: parseOptionalInt(opts.maxNonTestFiles, "max_non_test_files") ?? 10,
    },
  };
  if (allowedWritePaths.length > 0) {
    synthesizeTaskRole({ card, repoDir });
  }
  return card;
}

function assertValidCardWithSkills(card, { repoDir, skillSearchRoots } = {}) {
  const verdict = validateTaskCard(card, { repoDir, skillSearchRoots });
  if (!verdict.ok) {
    throw new Error(`TASK_CARD_INVALID: ${verdict.errors.join("; ")}`);
  }
}

export function createTaskCardFile(options) {
  const repoDir = options.repoDir ?? ROOT;
  const absQueueDir = path.resolve(options.queueDir ?? path.join(ROOT, DEFAULT_QUEUE_REL));
  const dirs = ensureQueueDirs(absQueueDir);
  const taskId = String(options.id ?? "").trim();
  if (!taskId) {
    throw new Error("TASK_ID_REQUIRED: --id / ID is required");
  }
  const existing = findCardAcrossBuckets(absQueueDir, taskId);
  if (existing.length > 0) {
    throw new Error(
      `TASK_ALREADY_EXISTS: "${taskId}" already exists in ${existing[0].bucket} (${existing[0].filePath})`,
    );
  }
  const card = buildNewCardObject(taskId, options, repoDir);
  assertValidCardWithSkills(card, { repoDir, skillSearchRoots: options.skillSearchRoots });
  const filePath = path.join(dirs.pending, `${taskId}.json`);
  fs.writeFileSync(filePath, `${JSON.stringify(card, null, 2)}\n`, "utf8");
  return { ok: true, task_id: taskId, bucket: "pending", path: filePath, card };
}

function setNonEmptyStringField(target, key, raw) {
  if (raw !== undefined && String(raw).trim() !== "") {
    target[key] = String(raw).trim();
  }
}

function applyBudgetPatch(budgets, patch) {
  const maxMin = parseOptionalInt(patch.maxDurationMin, "max_duration_min");
  if (maxMin !== undefined) budgets.max_duration_min = maxMin;
  const maxFiles = parseOptionalInt(patch.maxNonTestFiles, "max_non_test_files");
  if (maxFiles !== undefined) budgets.max_non_test_files = maxFiles;
}

function updatePatchedRole(next, patch, repoDir) {
  if (patch.role !== undefined) {
    next.role = resolveCardRoleField(patch.role, next.allowed_write_paths, repoDir);
    return;
  }
  if (!next.role || patch.paths !== undefined) {
    next.role = resolveCardRoleField("", next.allowed_write_paths, repoDir);
  }
}

function updatePatchedSkills(next, card, patch) {
  if (patch.skills !== undefined) {
    next.skills = mergeCardSkills({
      allowedWritePaths: next.allowed_write_paths,
      explicitSkills: normalizeStringList(patch.skills),
      replace: true,
    });
    return;
  }
  if (patch.paths !== undefined) {
    next.skills = mergeCardSkills({
      allowedWritePaths: next.allowed_write_paths,
      existingSkills: Array.isArray(card.skills) ? card.skills : [],
    });
  }
}

function applyCardPatch(card, patch, repoDir = ROOT) {
  const next = { ...card, budgets: { ...(card.budgets ?? {}) } };
  setNonEmptyStringField(next, "goal", patch.goal);
  setNonEmptyStringField(next, "type", patch.type);
  const prio = parseOptionalInt(patch.priority, "priority");
  if (prio !== undefined) next.priority = prio;
  if (patch.paths !== undefined) next.allowed_write_paths = splitCsv(patch.paths);
  updatePatchedRole(next, patch, repoDir);
  if (patch.contracts !== undefined) next.locked_contracts = splitCsv(patch.contracts);
  if (patch.dependsOn !== undefined) {
    next.depends_on = splitCsv(patch.dependsOn);
    next.upstream_handoffs = buildUpstreamHandoffPaths(next.depends_on);
  }
  updatePatchedSkills(next, card, patch);
  if (patch.ac !== undefined) next.acceptance_criteria = parseAcceptanceCriteriaInput(patch.ac);
  if (patch.cmd !== undefined && String(patch.cmd).trim() !== "") {
    next.acceptance_commands = buildAcceptanceCommandList(patch.cmd);
  }
  applyBudgetPatch(next.budgets, patch);
  if (Array.isArray(next.allowed_write_paths) && next.allowed_write_paths.length > 0) {
    synthesizeTaskRole({ card: next, repoDir });
  }
  return next;
}

export function updateTaskCardFile({
  repoDir = ROOT,
  queueDir = path.join(ROOT, DEFAULT_QUEUE_REL),
  id,
  bucket = null,
  patch = {},
  skillSearchRoots,
}) {
  const absQueueDir = path.resolve(queueDir);
  const matches = findCardAcrossBuckets(absQueueDir, String(id ?? "").trim(), bucket);
  if (matches.length === 0) {
    throw new Error(`TASK_NOT_FOUND: "${id}" not found in queue`);
  }
  if (matches.length > 1) {
    throw new Error(
      `TASK_AMBIGUOUS: "${id}" exists in multiple buckets (${matches.map((m) => m.bucket).join(", ")}); specify --bucket`,
    );
  }
  const target = matches[0];
  if (!target.card) {
    throw new Error(`TASK_JSON_CORRUPT: "${target.filePath}" cannot be parsed as JSON`);
  }
  const updated = applyCardPatch(target.card, patch, repoDir);
  assertValidCardWithSkills(updated, { repoDir, skillSearchRoots });
  fs.writeFileSync(target.filePath, `${JSON.stringify(updated, null, 2)}\n`, "utf8");
  return {
    ok: true,
    task_id: updated.task_id,
    bucket: target.bucket,
    path: target.filePath,
    card: updated,
  };
}

export function deleteTaskCardFile({
  queueDir = path.join(ROOT, DEFAULT_QUEUE_REL),
  id,
  bucket = null,
}) {
  const absQueueDir = path.resolve(queueDir);
  const matches = findCardAcrossBuckets(absQueueDir, String(id ?? "").trim(), bucket);
  if (matches.length === 0) {
    throw new Error(`TASK_NOT_FOUND: "${id}" not found in queue`);
  }
  if (matches.length > 1) {
    throw new Error(
      `TASK_AMBIGUOUS: "${id}" exists in multiple buckets (${matches.map((m) => m.bucket).join(", ")}); specify --bucket`,
    );
  }
  const target = matches[0];
  fs.rmSync(target.filePath);
  return { ok: true, task_id: String(id), deleted_from: target.bucket, path: target.filePath };
}

export function showTaskCard({
  repoDir = ROOT,
  queueDir = path.join(ROOT, DEFAULT_QUEUE_REL),
  id,
  bucket = null,
}) {
  const absQueueDir = path.resolve(queueDir);
  const taskId = String(id ?? "").trim();
  const matches = findCardAcrossBuckets(absQueueDir, taskId, bucket);
  if (matches.length === 0) {
    throw new Error(`TASK_NOT_FOUND: "${taskId}" not found in queue`);
  }
  const target = matches[0];
  const handoffPath = path.join(repoDir, ".agents/harness/runs", taskId, "handoff.json");
  let latestHandoff = null;
  if (fs.existsSync(handoffPath)) {
    try {
      latestHandoff = JSON.parse(fs.readFileSync(handoffPath, "utf8"));
    } catch {
      latestHandoff = { parse_error: true, path: handoffPath };
    }
  }
  return {
    task_id: taskId,
    bucket: target.bucket,
    path: target.filePath,
    card: target.card,
    latest_handoff: latestHandoff,
  };
}

export function listTaskCards({
  repoDir = ROOT,
  queueDir = path.join(ROOT, DEFAULT_QUEUE_REL),
  bucket = null,
}) {
  const status = inspectQueueStatus({ repoDir, queueDir });
  if (bucket && QUEUE_BUCKETS.includes(bucket)) {
    return { queue_dir: status.queue_dir, bucket, items: status[bucket] };
  }
  return status;
}

export function validateQueueCards({
  repoDir = ROOT,
  queueDir = path.join(ROOT, DEFAULT_QUEUE_REL),
  id = null,
  skillSearchRoots,
}) {
  const absQueueDir = path.resolve(queueDir);
  if (id) {
    const shown = showTaskCard({ repoDir, queueDir: absQueueDir, id });
    const verdict = validateTaskCard(shown.card, { repoDir, skillSearchRoots });
    return {
      ok: verdict.ok,
      results: [{ task_id: shown.task_id, bucket: shown.bucket, ...verdict }],
    };
  }
  const status = inspectQueueStatus({ repoDir, queueDir: absQueueDir });
  const results = status.pending.map((item) => ({
    task_id: item.task_id,
    readiness: item.readiness,
    ok: item.readiness !== "INVALID_CARD" && item.readiness !== "CYCLE_DETECTED",
    reason: item.reason,
  }));
  return { ok: results.every((r) => r.ok), results };
}

function readFlag(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx < 0) return null;
  const val = argv[idx + 1];
  return val !== undefined && !val.startsWith("--") ? val : null;
}

function resolveCardPathForOnce(repoDir, queueDir, cardRef) {
  if (fs.existsSync(path.resolve(cardRef))) {
    return path.resolve(cardRef);
  }
  const matches = findCardAcrossBuckets(queueDir, cardRef);
  if (matches.length > 0) {
    return matches[0].filePath;
  }
  throw new Error(`TASK_CARD_NOT_FOUND: "${cardRef}" in ${queueDir} or ${repoDir}`);
}

function runPreflightCheck(agent) {
  const bin = String(agent || DEFAULT_AGENT)
    .trim()
    .toLowerCase();
  const res = spawnSync("which", [bin], { encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error(`AGENT_CLI_NOT_FOUND: "${bin}" is not installed on PATH`);
  }
}

function startProgressSession(enabled) {
  if (!enabled) {
    return { stop: () => undefined };
  }
  const progressFile = path.join(
    os.tmpdir(),
    `pcr-unattended-progress-${process.pid}-${Date.now()}.log`,
  );
  fs.writeFileSync(progressFile, "", "utf8");
  const prevEnv = process.env.PCR_PROGRESS_FILE;
  process.env.PCR_PROGRESS_FILE = progressFile;

  const watcher = spawn(
    process.execPath,
    [PROGRESS_HELPER_PATH, "--watch", progressFile, "--parent-pid", String(process.pid)],
    { stdio: ["ignore", "ignore", "inherit"], env: process.env },
  );

  return {
    stop() {
      try {
        watcher.kill("SIGTERM");
      } catch {
        // Watcher may have already exited on parent termination.
      }
      if (prevEnv === undefined) {
        Reflect.deleteProperty(process.env, "PCR_PROGRESS_FILE");
      } else {
        process.env.PCR_PROGRESS_FILE = prevEnv;
      }
      fs.rmSync(progressFile, { force: true });
    },
  };
}

function resolveStrictSkillsFlag(argv) {
  if (argv.includes("--no-strict-skills")) return false;
  if (argv.includes("--strict-skills")) return true;
  const envRaw = String(process.env.STRICT_SKILLS ?? "")
    .trim()
    .toLowerCase();
  if (envRaw === "0" || envRaw === "false" || envRaw === "off") return false;
  return true;
}

function resolveRunOptions(argv, repoDir = ROOT) {
  const agent = readFlag(argv, "--agent") ?? process.env.AGENT ?? DEFAULT_AGENT;
  const model = readFlag(argv, "--model") ?? process.env.MODEL ?? "";
  const effort = readFlag(argv, "--effort") ?? process.env.EFFORT ?? "";
  const dryRun = argv.includes("--dry-run");
  const strictSkills = resolveStrictSkillsFlag(argv);
  const showProgress =
    !dryRun &&
    !argv.includes("--no-progress") &&
    !argv.includes("--quiet") &&
    process.env.PCR_NO_PROGRESS !== "1";
  const executorCmd = dryRun
    ? ""
    : buildExecutorCommand({
        agent,
        model,
        effort,
        progress: showProgress,
        stageHandoffs: true,
        strictSkills,
        repoDir,
      });
  if (!dryRun) runPreflightCheck(agent);
  return {
    dryRun,
    showProgress,
    executorCmd,
    baseBranch: readFlag(argv, "--base") ?? "main",
    skipVerifyRed: argv.includes("--skip-verify-red"),
  };
}

function handleRunOrOnce(subcommand, argv, repoDir, queueDir) {
  const { showProgress, ...opts } = resolveRunOptions(argv, repoDir);
  const explicitCard = readFlag(argv, "--card");
  const progressSession = startProgressSession(showProgress);
  let exitCode = 0;

  try {
    if (subcommand === "once" && explicitCard) {
      const cardPath = resolveCardPathForOnce(repoDir, queueDir, explicitCard);
      const res = runUnattendedTask({ repoDir, cardPath, ...opts });
      console.log(JSON.stringify(res.handoff, null, 2));
      exitCode = res.ok ? 0 : 1;
    } else {
      const maxTasks =
        subcommand === "once"
          ? 1
          : (parseOptionalInt(readFlag(argv, "--max-tasks"), "--max-tasks") ?? 20);
      const maxTotalMin =
        parseOptionalInt(readFlag(argv, "--max-total-min"), "--max-total-min") ?? 180;
      const res = runUnattendedQueue({ repoDir, queueDir, maxTasks, maxTotalMin, ...opts });
      console.log(
        JSON.stringify(
          { ...res.report, report_json: res.jsonPath, report_md: res.mdPath },
          null,
          2,
        ),
      );
    }
  } finally {
    progressSession.stop();
  }

  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}

function buildCleanGitEnv() {
  const env = { ...process.env };
  for (const key of [
    "GIT_DIR",
    "GIT_INDEX_FILE",
    "GIT_WORK_TREE",
    "GIT_COMMON_DIR",
    "GIT_OBJECT_DIRECTORY",
    "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  ]) {
    Reflect.deleteProperty(env, key);
  }
  return env;
}

function deleteMergedUnattendedBranch(repoDir, taskId) {
  const branch = `unattended/${String(taskId ?? "").trim()}`;
  const gitEnv = buildCleanGitEnv();
  const existsRes = spawnSync("git", ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`], {
    cwd: repoDir,
    encoding: "utf8",
    env: gitEnv,
  });
  if (existsRes.status !== 0) {
    return { branch, branch_deleted: false, branch_cleanup_note: "not_found" };
  }
  const delRes = spawnSync("git", ["branch", "-d", branch], {
    cwd: repoDir,
    encoding: "utf8",
    env: gitEnv,
  });
  if (delRes.status === 0) {
    return { branch, branch_deleted: true, branch_cleanup_note: "deleted" };
  }
  const warning = `${delRes.stderr ?? ""}\n${delRes.stdout ?? ""}`
    .trim()
    .split(/\r?\n/)
    .find((line) => line.trim().length > 0);
  return {
    branch,
    branch_deleted: false,
    branch_cleanup_note: "retained_unmerged",
    ...(warning ? { branch_cleanup_warning: warning } : {}),
  };
}

export function markTaskMergedAndCleanup({
  repoDir = ROOT,
  queueDir = path.join(ROOT, DEFAULT_QUEUE_REL),
  taskId,
}) {
  const moved = markQueueTaskMerged({ taskId, queueDir });
  const cleanup = deleteMergedUnattendedBranch(repoDir, taskId);
  return { ...moved, ...cleanup };
}

function handleTaskSubcommand(argv, repoDir, queueDir) {
  const action = argv[1];
  const rest = argv.slice(2);
  const id = readFlag(rest, "--id") ?? (rest[0] && !rest[0].startsWith("--") ? rest[0] : "");
  const bucket = readFlag(rest, "--bucket");

  const handlers = {
    list: () => listTaskCards({ repoDir, queueDir, bucket }),
    show: () => showTaskCard({ repoDir, queueDir, id, bucket }),
    create: () =>
      createTaskCardFile({
        repoDir,
        queueDir,
        id,
        role: readFlag(rest, "--role") ?? "",
        type: readFlag(rest, "--type") ?? "maintenance",
        goal: readFlag(rest, "--goal") ?? "",
        paths: readFlag(rest, "--paths") ?? "",
        cmd: readFlag(rest, "--cmd") ?? "",
        contracts: readFlag(rest, "--contracts") ?? "",
        dependsOn: readFlag(rest, "--depends-on") ?? "",
        skills: readFlag(rest, "--skills") ?? "",
        priority: readFlag(rest, "--priority"),
        ac: readFlag(rest, "--ac") ?? "",
        maxDurationMin: readFlag(rest, "--max-min"),
        maxNonTestFiles: readFlag(rest, "--max-files"),
      }),
    update: () =>
      updateTaskCardFile({
        repoDir,
        queueDir,
        id,
        bucket,
        patch: {
          role: readFlag(rest, "--role") ?? undefined,
          goal: readFlag(rest, "--goal") ?? undefined,
          type: readFlag(rest, "--type") ?? undefined,
          priority: readFlag(rest, "--priority") ?? undefined,
          paths: readFlag(rest, "--paths") ?? undefined,
          contracts: readFlag(rest, "--contracts") ?? undefined,
          dependsOn: readFlag(rest, "--depends-on") ?? undefined,
          skills: readFlag(rest, "--skills") ?? undefined,
          ac: readFlag(rest, "--ac") ?? undefined,
          cmd: readFlag(rest, "--cmd") ?? undefined,
          maxDurationMin: readFlag(rest, "--max-min") ?? undefined,
          maxNonTestFiles: readFlag(rest, "--max-files") ?? undefined,
        },
      }),
    delete: () => deleteTaskCardFile({ queueDir, id, bucket }),
    merged: () => markTaskMergedAndCleanup({ repoDir, queueDir, taskId: id }),
    requeue: () => requeueBlockedTask({ taskId: id, queueDir }),
    validate: () => validateQueueCards({ repoDir, queueDir, id: id || null }),
  };

  const fn = action ? handlers[action] : undefined;
  if (!fn) {
    printUsage();
    process.exit(1);
  }
  const out = fn();
  console.log(JSON.stringify(out, null, 2));
  if (action === "validate" && !out.ok) {
    process.exit(1);
  }
}

function printUsage() {
  console.error(
    [
      "Usage: pnpm unattended <command> [options]  (or: pnpm task <subcommand> [options])",
      "  status                                    Inspect queue status and dependency readiness",
      "  once   [--agent agy|claude|codex|gemini] [--model <m>] [--effort <e>] [--card <id|path>] [--no-progress] [--no-strict-skills]",
      "  run    [--agent agy|claude|codex|gemini] [--model <m>] [--effort <e>] [--max-tasks N] [--max-total-min M] [--dry-run] [--no-progress] [--no-strict-skills]",
      "  task list     [--bucket pending|review|blocked|done]",
      "  task show     <id>",
      '  task create   --id <id> --goal "<g>" --paths "p1,p2" --cmd "<c>" [--type maintenance|locked_feature] [--priority N] [--depends-on "a,b"] [--contracts "f1,f2"] [--skills "s1,s2"] [--ac "AC-1:desc;AC-2:desc"]',
      "  task update   <id> [--goal ...] [--priority N] [--depends-on ...] [--paths ...] [--contracts ...] [--skills ...] [--ac ...] [--cmd ...]",
      "  task delete   <id> [--bucket ...]",
      "  task merged   <id>",
      "  task requeue  <id>",
      "  task validate [id]",
    ].join("\n"),
  );
}

function main() {
  const argv = process.argv.slice(2);
  const subcommand = argv[0];
  const repoDir = path.resolve(readFlag(argv, "--repo") ?? ROOT);
  const queueDir = path.resolve(
    readFlag(argv, "--queue-dir") ?? path.join(repoDir, DEFAULT_QUEUE_REL),
  );

  if (subcommand === "status") {
    console.log(JSON.stringify(inspectQueueStatus({ repoDir, queueDir }), null, 2));
    return;
  }
  if (subcommand === "once" || subcommand === "run") {
    handleRunOrOnce(subcommand, argv, repoDir, queueDir);
    return;
  }
  if (subcommand === "task") {
    handleTaskSubcommand(argv, repoDir, queueDir);
    return;
  }
  printUsage();
  process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}
