#!/usr/bin/env node
/**
 * Live terminal progress wrapper and stderr watcher for unattended execution.
 *
 * Keeps `unattended-runner.mjs` synchronous and stdout JSON-clean while printing
 * real-time tool/step progress and periodic heartbeats to host terminal stderr
 * (plus persisting a copy to `$PCR_RUN_DIR/live.log` when available).
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { synthesizeTaskRole } from "./role-resolver.mjs";

import { writeResolvedSkillsManifest } from "./unattended-skills.mjs";

const DEFAULT_HEARTBEAT_MS = 15_000;
const WATCH_POLL_MS = 250;
const MAX_DETAIL_LENGTH = 80;
const RUNS_REL_PREFIX = ".agents/harness/runs/";
const HANDOFF_NOTICE =
  "上游交接只读参考；若与当前 worktree 真实代码或 locked_contracts 冲突，一律以真实代码与锁定契约为准。";
const SENSITIVE_ASSIGN_RE =
  /\b(token|secret|password|passwd|cookie|authorization|api[_-]?key)\s*[:=]\s*\S+/gi;

export function formatElapsedMs(elapsedMs) {
  const safeSec = Math.max(0, Math.floor((Number.isFinite(elapsedMs) ? elapsedMs : 0) / 1000));
  const mins = String(Math.floor(safeSec / 60)).padStart(2, "0");
  const secs = String(safeSec % 60).padStart(2, "0");
  return `${mins}m${secs}s`;
}

export function formatWallClock(date = new Date()) {
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  const ss = String(date.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function sanitizeProgressDetail(raw, maxLen = MAX_DETAIL_LENGTH) {
  if (typeof raw !== "string") return "";
  const collapsed = raw.replace(/\s+/g, " ").trim().replace(SENSITIVE_ASSIGN_RE, "$1=[REDACTED]");
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, Math.max(0, maxLen - 1))}…`;
}

function pickFirstString(obj, keys) {
  if (!obj || typeof obj !== "object") return "";
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  return "";
}

export function extractToolSummary(toolName, parameters) {
  const params = parameters && typeof parameters === "object" ? parameters : {};
  const cmd = pickFirstString(params, ["CommandLine", "command", "cmd"]);
  if (cmd) return sanitizeProgressDetail(cmd, 72);
  const targetPath = pickFirstString(params, [
    "Path",
    "TargetFile",
    "AbsolutePath",
    "SearchPath",
    "SearchDirectory",
    "DirectoryPath",
    "path",
  ]);
  if (targetPath) return sanitizeProgressDetail(path.basename(targetPath), 64);
  const query = pickFirstString(params, ["Query", "Pattern", "query"]);
  if (query) return sanitizeProgressDetail(query, 48);
  return toolName ? "" : "";
}

function formatDurationSec(rawSec) {
  if (typeof rawSec !== "number" || !Number.isFinite(rawSec)) return "";
  return `${rawSec.toFixed(1)}s`;
}

function formatToolStepUpdate(step) {
  const toolName = typeof step.tool_name === "string" ? step.tool_name : "tool";
  if (step.state === "ACTIVE") {
    const detail = extractToolSummary(toolName, step.tool_info?.parameters);
    const text = detail ? `[tool] ${toolName}: ${detail}` : `[tool] ${toolName}`;
    return { text, finalResponse: null };
  }
  if (step.state === "DONE") {
    const dur = formatDurationSec(step.duration_seconds);
    const text = dur ? `[done] ${toolName} (${dur})` : `[done] ${toolName}`;
    return { text, finalResponse: null };
  }
  return null;
}

function formatAgentResponseDone(step) {
  const dur = formatDurationSec(step.duration_seconds);
  const tokens = step.usage?.total_tokens;
  const meta = [dur, typeof tokens === "number" ? `tokens=${tokens}` : ""]
    .filter(Boolean)
    .join(", ");
  const text = meta ? `[step] 阶段推理完成 (${meta})` : "[step] 阶段推理完成";
  return { text, finalResponse: null };
}

function formatStepUpdateEvent(step) {
  if (step?.step_type === "tool") return formatToolStepUpdate(step);
  if (step?.step_type === "agent_response" && step.state === "DONE") {
    return formatAgentResponseDone(step);
  }
  return null;
}

function formatResultEvent(result) {
  const status = typeof result?.status === "string" ? result.status : "UNKNOWN";
  const dur = formatDurationSec(result?.duration_seconds);
  const turns = result?.num_turns;
  const meta = [dur, typeof turns === "number" ? `turns=${turns}` : ""].filter(Boolean).join(", ");
  const text = meta ? `[result] status=${status} (${meta})` : `[result] status=${status}`;
  const finalResponse = typeof result?.response === "string" ? result.response : "";
  return { text, finalResponse };
}

function parseJsonLine(rawLine) {
  const trimmed = typeof rawLine === "string" ? rawLine.trim() : "";
  if (!trimmed.startsWith("{")) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return null;
  }
}

export function formatAgyStreamLine(rawLine) {
  const parsed = parseJsonLine(rawLine);
  if (!parsed) return null;
  if (parsed.event === "init") {
    const model = typeof parsed.init?.model === "string" ? parsed.init.model : "default";
    return { text: `[init] 会话已启动 (model=${model})`, finalResponse: null };
  }
  if (parsed.event === "step_update") return formatStepUpdateEvent(parsed.step_update);
  if (parsed.event === "result") return formatResultEvent(parsed.result);
  return null;
}

function appendLineSafe(filePath, line) {
  if (!filePath) return;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.appendFileSync(filePath, `${line}\n`, "utf8");
  } catch {
    // Progress logging must never abort task execution.
  }
}

function buildAttemptPrefix() {
  const taskId = process.env.PCR_TASK_ID?.trim();
  const attempt = process.env.PCR_ATTEMPT_NUM?.trim();
  if (taskId && attempt) return `[${taskId}#${attempt}] `;
  if (taskId) return `[${taskId}] `;
  return "";
}

function createLineEmitter(progressFile, liveLogFile) {
  const prefix = buildAttemptPrefix();
  return (message) => {
    const line = `${prefix}${message}`;
    appendLineSafe(progressFile, line);
    if (liveLogFile && liveLogFile !== progressFile) {
      appendLineSafe(liveLogFile, `[${formatWallClock()}] ${line}`);
    }
  };
}

function handleAgyStdoutLine(line, emit, state) {
  const formatted = formatAgyStreamLine(line);
  if (formatted) {
    emit(formatted.text);
    if (formatted.finalResponse !== null) {
      state.finalResponse = formatted.finalResponse;
    }
    return;
  }
  const trimmed = line.trim();
  if (trimmed.length > 0 && !trimmed.startsWith("{")) {
    state.plainLines.push(line);
  }
}

function wireStreamLines(stream, onLine) {
  let buffer = "";
  stream.setEncoding("utf8");
  stream.on("data", (chunk) => {
    buffer += chunk;
    const parts = buffer.split(/\r?\n/);
    buffer = parts.pop() ?? "";
    for (const part of parts) {
      onLine(part);
    }
  });
  stream.on("end", () => {
    if (buffer.length > 0) {
      onLine(buffer);
      buffer = "";
    }
  });
}

function flushAgyFinalOutput(agyState) {
  const outText =
    agyState.finalResponse !== null ? agyState.finalResponse : agyState.plainLines.join("\n");
  if (outText.length > 0) {
    process.stdout.write(outText.endsWith("\n") ? outText : `${outText}\n`);
  }
}

function finalizeWrapExit({ isAgy, agyState, agent, emit, startedMs, code, signal }) {
  const elapsed = formatElapsedMs(Date.now() - startedMs);
  const exitCode = typeof code === "number" ? code : 1;
  if (isAgy) {
    flushAgyFinalOutput(agyState);
  }
  const statusLabel = signal ? `signal=${signal}` : `exit=${exitCode}`;
  emit(`[exit] ${agent} 执行器结束 (${statusLabel}, 耗时 ${elapsed})`);
  process.exit(exitCode);
}

function normalizeSafeRunsRelPath(rawPath) {
  if (typeof rawPath !== "string") return null;
  const cleaned = rawPath.trim().replace(/\\/g, "/").replace(/^\.\//, "");
  if (!cleaned || path.isAbsolute(cleaned) || cleaned.includes("..")) return null;
  if (!cleaned.startsWith(RUNS_REL_PREFIX) || !cleaned.endsWith("/handoff.json")) return null;
  return cleaned;
}

function collectSafeRunsPaths(candidates) {
  const refs = [];
  for (const raw of candidates) {
    const safe = normalizeSafeRunsRelPath(raw);
    if (safe && !refs.includes(safe)) {
      refs.push(safe);
    }
  }
  return refs;
}

function resolveCardHandoffRefs(card) {
  if (Array.isArray(card?.upstream_handoffs)) {
    return collectSafeRunsPaths(card.upstream_handoffs);
  }
  if (!Array.isArray(card?.depends_on)) {
    return [];
  }
  const derived = card.depends_on
    .filter((depId) => typeof depId === "string" && depId.trim().length > 0)
    .map((depId) => `${RUNS_REL_PREFIX}${depId.trim()}/handoff.json`);
  return collectSafeRunsPaths(derived);
}

function toStringArray(raw) {
  if (Array.isArray(raw)) {
    return raw.filter((item) => typeof item === "string" && item.trim().length > 0);
  }
  if (typeof raw === "string" && raw.trim().length > 0) {
    return [raw.trim()];
  }
  return [];
}

function firstNonEmptyList(...candidates) {
  for (const candidate of candidates) {
    const list = toStringArray(candidate);
    if (list.length > 0) return list;
  }
  return [];
}

function pickFirstText(...candidates) {
  for (const candidate of candidates) {
    if (typeof candidate === "string" && candidate.trim().length > 0) {
      return candidate.trim();
    }
  }
  return "";
}

export function compactHandoffForAgent(rawHandoff, agentReport = null) {
  const runnerObj = rawHandoff && typeof rawHandoff === "object" ? rawHandoff : null;
  const agentObj = agentReport && typeof agentReport === "object" ? agentReport : null;
  if (!runnerObj && !agentObj) return null;

  return {
    _notice: HANDOFF_NOTICE,
    task_id: pickFirstText(agentObj?.task_id, runnerObj?.task_id),
    landed_commit: pickFirstText(agentObj?.landed_commit, runnerObj?.merged_sha),
    implementation_choices: firstNonEmptyList(
      agentObj?.implementation_choices,
      agentObj?.summary,
      runnerObj?.summary,
    ),
    public_interfaces: firstNonEmptyList(agentObj?.public_interfaces, runnerObj?.changed_files),
    deferred_items: firstNonEmptyList(
      agentObj?.deferred_items,
      agentObj?.assumptions,
      runnerObj?.assumptions,
    ),
    pitfalls: firstNonEmptyList(agentObj?.pitfalls),
  };
}

function readJsonSilent(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function readOptionalJson(filePath) {
  return fs.existsSync(filePath) ? readJsonSilent(filePath) : null;
}

function stageSingleHandoff(absRepo, absWt, relPath) {
  const srcPath = path.resolve(absRepo, relPath);
  if (!srcPath.startsWith(`${absRepo}${path.sep}`)) return false;

  const rawHandoff = readOptionalJson(srcPath);
  const agentReport = readOptionalJson(path.join(path.dirname(srcPath), "agent-report.json"));
  const compacted = compactHandoffForAgent(rawHandoff, agentReport);
  if (!compacted) return false;

  const destPath = path.resolve(absWt, relPath);
  if (!destPath.startsWith(`${absWt}${path.sep}`)) return false;
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  fs.writeFileSync(destPath, `${JSON.stringify(compacted, null, 2)}\n`, "utf8");
  return true;
}

export function stageUpstreamHandoffs({ cardPath, repoRoot, worktreeDir }) {
  if (!cardPath || !repoRoot || !worktreeDir) return [];
  const absRepo = path.resolve(repoRoot);
  const absWt = path.resolve(worktreeDir);
  if (absRepo === absWt) return [];

  const refs = resolveCardHandoffRefs(readJsonSilent(cardPath));
  return refs.filter((relPath) => stageSingleHandoff(absRepo, absWt, relPath));
}

function canSynthesizeRoleForRepo(absRepo, card) {
  if (!fs.existsSync(path.join(absRepo, ".agents/harness/roles"))) return false;
  const hasExplicitRole = typeof card.role === "string" && card.role.trim().length > 0;
  const hasWritePaths =
    Array.isArray(card.allowed_write_paths) && card.allowed_write_paths.length > 0;
  return hasExplicitRole || hasWritePaths;
}

export function stageTaskRoleConfig({ cardPath, repoRoot, worktreeDir, requestedEffort = "" }) {
  if (!cardPath || !repoRoot || !worktreeDir) return null;
  const card = readJsonSilent(cardPath);
  if (!card || typeof card.task_id !== "string" || !card.task_id.trim()) return null;

  const absRepo = path.resolve(repoRoot);
  if (!canSynthesizeRoleForRepo(absRepo, card)) return null;
  const absWt = path.resolve(worktreeDir);
  const taskId = card.task_id.trim();
  const effectiveRole = synthesizeTaskRole({ card, repoDir: absRepo, requestedEffort });
  const relPath = `${RUNS_REL_PREFIX}${taskId}/role.json`;
  const serialized = `${JSON.stringify(effectiveRole, null, 2)}\n`;

  const repoDest = path.resolve(absRepo, relPath);
  if (repoDest.startsWith(`${absRepo}${path.sep}`)) {
    fs.mkdirSync(path.dirname(repoDest), { recursive: true });
    fs.writeFileSync(repoDest, serialized, "utf8");
  }

  let wtDest = repoDest;
  if (absWt !== absRepo) {
    wtDest = path.resolve(absWt, relPath);
    if (wtDest.startsWith(`${absWt}${path.sep}`)) {
      fs.mkdirSync(path.dirname(wtDest), { recursive: true });
      fs.writeFileSync(wtDest, serialized, "utf8");
    }
  }

  return { roleId: effectiveRole.role_id, relPath, absRolePath: wtDest, effectiveRole };
}

function parseWrapArgs(argv) {
  const agent = (argv[1] ?? "agy").trim().toLowerCase();
  const sepIdx = argv.indexOf("--");
  const flagSlice = sepIdx >= 0 ? argv.slice(2, sepIdx) : argv.slice(2);
  const commandParts = sepIdx >= 0 ? argv.slice(sepIdx + 1) : [];
  const repoRoot = readFlag(flagSlice, "--repo-root") ?? "";
  const effort = readFlag(flagSlice, "--effort") ?? "";
  const silent = flagSlice.includes("--silent");
  return { agent, repoRoot, effort, silent, commandParts };
}

function attachTaskRoleEnv({ cardPath, repoRoot, worktreeDir, effort, childEnv, emit }) {
  if (!cardPath || !repoRoot) return;
  try {
    const stagedRole = stageTaskRoleConfig({
      cardPath,
      repoRoot,
      worktreeDir,
      requestedEffort: effort,
    });
    if (stagedRole) {
      childEnv.PCR_AGENT_ROLE = stagedRole.roleId;
      childEnv.PCR_ROLE_CONFIG_PATH = stagedRole.absRolePath;
      emit(`[role] 已装载角色 ${stagedRole.roleId} (${stagedRole.relPath})`);
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    emit(`[error] 角色装配校验失败: ${sanitizeProgressDetail(msg)}`);
    console.error(msg);
    process.exit(2);
  }
}

function prepareWrapContext({ repoRoot, effort, emit }) {
  const cardPath = process.env.PCR_TASK_CARD ?? "";
  const worktreeDir = process.env.PCR_WORKTREE_DIR || process.cwd();
  const childEnv = { ...process.env };

  attachTaskRoleEnv({ cardPath, repoRoot, worktreeDir, effort, childEnv, emit });

  const stagedHandoffs = stageUpstreamHandoffs({ cardPath, repoRoot, worktreeDir });
  if (stagedHandoffs.length > 0) {
    emit(`[handoff] 已同步 ${stagedHandoffs.length} 份上游 handoff.json 至工作副本`);
  }

  const skillsVerdict = writeResolvedSkillsManifest({
    cardPath,
    repoRoot,
    runDir: process.env.PCR_RUN_DIR ?? "",
  });
  if (!skillsVerdict.ok) {
    const errMsg = `TASK_SKILLS_INVALID: ${skillsVerdict.errors.join("; ")}`;
    emit(`[error] ${errMsg}`);
    console.error(errMsg);
    process.exit(2);
  }
  if (skillsVerdict.manifestPath) {
    childEnv.PCR_RESOLVED_SKILLS_PATH = skillsVerdict.manifestPath;
    const names = skillsVerdict.resolved.map((item) => item.name).join(", ");
    emit(`[skills] 已解析 ${skillsVerdict.resolved.length} 项任务技能: ${names}`);
  }
  return childEnv;
}

function runWrapMode({ agent, repoRoot, effort, silent, commandParts }) {
  if (commandParts.length === 0) {
    console.error(
      "Usage: unattended-progress.mjs --wrap <agent> [--repo-root <dir>] [--effort <tier>] [--silent] -- <cmd> [args...]",
    );
    process.exit(2);
  }
  const progressFile = silent ? "" : (process.env.PCR_PROGRESS_FILE ?? "");
  const liveLogFile =
    !silent && process.env.PCR_RUN_DIR ? path.join(process.env.PCR_RUN_DIR, "live.log") : "";
  const emit = createLineEmitter(progressFile, liveLogFile);
  const startedMs = Date.now();
  const isAgyStream = agent === "agy" && !silent;
  const childEnv = prepareWrapContext({ repoRoot, effort, emit });

  emit(`[start] 启动 ${agent} 执行器`);

  const child = spawn(commandParts[0], commandParts.slice(1), {
    stdio: ["inherit", "pipe", "pipe"],
    env: childEnv,
  });

  const agyState = { finalResponse: null, plainLines: [] };

  if (isAgyStream) {
    wireStreamLines(child.stdout, (line) => handleAgyStdoutLine(line, emit, agyState));
  } else {
    child.stdout.on("data", (chunk) => process.stdout.write(chunk));
  }

  child.stderr.on("data", (chunk) => {
    process.stderr.write(chunk);
  });

  child.on("error", (err) => {
    emit(`[error] 执行器启动失败: ${sanitizeProgressDetail(err.message)}`);
    console.error(err.message);
    process.exit(127);
  });

  child.on("close", (code, signal) => {
    finalizeWrapExit({ isAgy: isAgyStream, agyState, agent, emit, startedMs, code, signal });
  });
}

function isProcessAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readNewProgressLines(filePath, offsetRef) {
  if (!fs.existsSync(filePath)) return [];
  const stat = fs.statSync(filePath);
  if (stat.size <= offsetRef.bytes) return [];
  const len = stat.size - offsetRef.bytes;
  const buf = Buffer.alloc(len);
  const fd = fs.openSync(filePath, "r");
  try {
    fs.readSync(fd, buf, 0, len, offsetRef.bytes);
  } finally {
    fs.closeSync(fd);
  }
  const chunk = `${offsetRef.partial}${buf.toString("utf8")}`;
  offsetRef.bytes = stat.size;
  const parts = chunk.split(/\r?\n/);
  offsetRef.partial = parts.pop() ?? "";
  return parts.filter((line) => line.length > 0);
}

function writeStderrProgress(startedMs, text) {
  const line = `[${formatWallClock()} +${formatElapsedMs(Date.now() - startedMs)}] ${text}\n`;
  process.stderr.write(line);
}

function runWatchMode(progressFile, parentPid, heartbeatMs) {
  const startedMs = Date.now();
  const offsetRef = { bytes: 0, partial: "" };
  let lastOutputMs = startedMs;
  let lastSummary = "正在初始化任务与工作副本";

  const flush = () => {
    const lines = readNewProgressLines(progressFile, offsetRef);
    for (const line of lines) {
      writeStderrProgress(startedMs, line);
      lastSummary = sanitizeProgressDetail(line, 64);
      lastOutputMs = Date.now();
    }
  };

  writeStderrProgress(startedMs, "[unattended] 无人值守任务已启动，实时显示执行进度...");

  const timer = setInterval(() => {
    flush();
    if (parentPid > 0 && !isProcessAlive(parentPid)) {
      clearInterval(timer);
      flush();
      process.exit(0);
    }
    const now = Date.now();
    if (now - lastOutputMs >= heartbeatMs) {
      writeStderrProgress(startedMs, `[heartbeat] 运行中（最近动态: ${lastSummary}）`);
      lastOutputMs = now;
    }
  }, WATCH_POLL_MS);

  const stop = () => {
    clearInterval(timer);
    flush();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

function readFlag(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx < 0) return null;
  const val = argv[idx + 1];
  return val !== undefined && !val.startsWith("--") ? val : null;
}

function main() {
  const argv = process.argv.slice(2);
  if (argv[0] === "--wrap") {
    runWrapMode(parseWrapArgs(argv));
    return;
  }
  if (argv[0] === "--watch") {
    const progressFile = argv[1];
    if (!progressFile) {
      console.error("Usage: unattended-progress.mjs --watch <progressFile> [--parent-pid <pid>]");
      process.exit(2);
    }
    const parentPid = Number.parseInt(readFlag(argv, "--parent-pid") ?? "0", 10) || 0;
    const heartbeatMs =
      Number.parseInt(readFlag(argv, "--heartbeat-ms") ?? String(DEFAULT_HEARTBEAT_MS), 10) ||
      DEFAULT_HEARTBEAT_MS;
    runWatchMode(progressFile, parentPid, Math.max(50, heartbeatMs));
    return;
  }
  console.error("Usage: unattended-progress.mjs (--wrap <agent> -- <cmd...> | --watch <file>)");
  process.exit(2);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
