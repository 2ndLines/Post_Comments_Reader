#!/usr/bin/env node
/**
 * Antigravity PreToolUse Lifecycle Guard (Converged Monorepo v3.0 — Hot Token Support).
 * Enforces:
 * 1. Worktree-aware role write-path whitelists when .swarm_role or PCR_AGENT_ROLE is set;
 * 2. Host-signed short-lived referee unlock token (`.agents/.referee_unlock_token.json`) for hot
 *    mid-session authorization while blocking agents from minting or touching unlock tokens;
 * 3. Pre-write content redlines (ShareExtension imports, OCR modules, ZDR userId leaks, BFF /v2/ops routes);
 * 4. Shell command safety anchored at command boundaries.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { recordGateEvent } from "./gate-telemetry.mjs";

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT_REPO_ROOT = fs.existsSync(path.join(SCRIPT_DIR, "../../package.json"))
  ? path.resolve(SCRIPT_DIR, "../..")
  : path.resolve(SCRIPT_DIR, "..");

function resolveWorktreeRoot(startDir) {
  let curr = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(curr, ".git"))) {
      return curr;
    }
    const parent = path.dirname(curr);
    if (parent === curr) break;
    curr = parent;
  }
  return SCRIPT_REPO_ROOT;
}

function resolveRefereeTokenPath(worktreeRoot) {
  if (process.env.PCR_REFEREE_TOKEN_PATH_OVERRIDE) {
    return path.resolve(process.env.PCR_REFEREE_TOKEN_PATH_OVERRIDE);
  }
  const candidate = path.join(worktreeRoot, ".agents/.referee_unlock_token.json");
  return fs.existsSync(candidate)
    ? candidate
    : path.join(SCRIPT_REPO_ROOT, ".agents/.referee_unlock_token.json");
}

function resolveRefereeSecretPath() {
  return process.env.PCR_REFEREE_SECRET_PATH_OVERRIDE
    ? path.resolve(process.env.PCR_REFEREE_SECRET_PATH_OVERRIDE)
    : path.join(os.homedir(), ".pcr_referee_hmac_key");
}

function isLiveValidTokenRecord(raw, nowMs) {
  if (!raw || typeof raw !== "object" || raw.version !== 1) return false;
  const issued = raw.issued_at_epoch_ms;
  const expires = raw.expires_at_epoch_ms;
  if (!Number.isSafeInteger(issued) || !Number.isSafeInteger(expires)) return false;
  if (expires <= issued || expires - issued > 30 * 60_000 || nowMs < issued || nowMs > expires) {
    return false;
  }
  return (
    typeof raw.nonce_hex === "string" &&
    /^[0-9a-f]{32}$/.test(raw.nonce_hex) &&
    typeof raw.hmac_sha256 === "string" &&
    /^[0-9a-f]{64}$/.test(raw.hmac_sha256)
  );
}

function hasValidHostRefereeToken(worktreeRoot) {
  const tokenPath = resolveRefereeTokenPath(worktreeRoot);
  const secretPath = resolveRefereeSecretPath();
  if (!fs.existsSync(tokenPath) || !fs.existsSync(secretPath)) {
    return false;
  }
  try {
    const raw = JSON.parse(fs.readFileSync(tokenPath, "utf8"));
    if (!isLiveValidTokenRecord(raw, Date.now())) {
      return false;
    }
    const secretHex = fs.readFileSync(secretPath, "utf8").trim();
    const canonical = `1|${raw.issued_at_epoch_ms}|${raw.expires_at_epoch_ms}|${raw.nonce_hex}`;
    const expectedMac = crypto
      .createHmac("sha256", Buffer.from(secretHex, "hex"))
      .update(canonical, "utf8")
      .digest("hex");
    return crypto.timingSafeEqual(
      Buffer.from(expectedMac, "hex"),
      Buffer.from(raw.hmac_sha256, "hex"),
    );
  } catch {
    return false;
  }
}

const PROTECTED_PREFIXES = [
  "contracts/",
  "scripts/harness/",
  ".githooks/",
  ".claude/rules/harness/",
];

const PROTECTED_EXACT = new Set([
  "scripts/lint-redlines.mjs",
  "scripts/verify-test-guardrails.mjs",
  "scripts/guardrails/baseline.json",
  "scripts/run-worktree-fast-gate.mjs",
  "scripts/verify-api-route-alignment.mjs",
  "scripts/verify-worktree-deliverable.mjs",
  "scripts/claude-code-hook.mjs",
  "scripts/referee-unlock-token.mjs",
  ".claude/settings.json",
  ".agents/hooks.json",
  ".agents/harness/risk-map.json",
  "AGENTS.md",
  "CLAUDE.md",
  "biome.json",
  "ios/.swiftlint.yml",
]);

function isProtectedRefereePath(relPath) {
  const norm = relPath.replace(/\\/g, "/").replace(/^\.\//, "");
  if (PROTECTED_EXACT.has(norm)) return true;
  return PROTECTED_PREFIXES.some(
    (prefix) => norm === prefix.slice(0, -1) || norm.startsWith(prefix),
  );
}

function escapeRegex(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const PROTECTED_SHELL_ENTRIES = [
  ...PROTECTED_PREFIXES.map((p) => `${escapeRegex(p)}[^\\s"'&|;]*`),
  ...[...PROTECTED_EXACT].map((p) => `${escapeRegex(p)}(?![A-Za-z0-9_./-])`),
].join("|");
const PROTECTED_TARGET = String.raw`["']?(?:\.\/)?(?:${PROTECTED_SHELL_ENTRIES})["']?`;

function stripNonShellHeredocs(cmd) {
  const lines = cmd.split("\n");
  const out = [];
  let endMarker = null;

  for (const line of lines) {
    if (endMarker !== null) {
      if (line.trim() === endMarker) {
        endMarker = null;
      }
      continue;
    }
    const hdMatch = line.match(/<<-?\s*['"]?([A-Za-z0-9_]+)['"]?/);
    if (hdMatch) {
      const beforeHd = line.slice(0, hdMatch.index);
      const isShellInterpreter = /\b(?:sh|bash|zsh|dash|ksh)\b[^;&|]*$/.test(beforeHd);
      out.push(line);
      if (!isShellInterpreter) {
        endMarker = hdMatch[1];
      }
      continue;
    }
    out.push(line);
  }
  return out.join("\n");
}

function stripCommitMessageLiterals(cmd) {
  return cmd
    .replace(/(?:-m|--message)(?:\s+|=)"(?:\\.|[^"\\])*"/g, '-m ""')
    .replace(/(?:-m|--message)(?:\s+|=)'[^']*'/g, "-m ''");
}

function matchesAllowedWritePrefix(effectiveRel, rawPrefix) {
  const prefix = String(rawPrefix ?? "")
    .trim()
    .replace(/\\/g, "/")
    .replace(/^\.\//, "");
  if (!prefix) return false;
  if (prefix === "*") return true;
  if (prefix.endsWith("/")) {
    return effectiveRel === prefix.slice(0, -1) || effectiveRel.startsWith(prefix);
  }
  return effectiveRel === prefix || effectiveRel.startsWith(`${prefix}/`);
}

function resolveTaskRoleConfigPath(worktreeRoot) {
  if (process.env.PCR_ROLE_CONFIG_PATH) {
    const explicit = path.resolve(worktreeRoot, process.env.PCR_ROLE_CONFIG_PATH);
    if (fs.existsSync(explicit)) return explicit;
  }
  const taskId = process.env.PCR_TASK_ID?.trim();
  if (taskId) {
    const candidate = path.join(worktreeRoot, ".agents/harness/runs", taskId, "role.json");
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function readAllowedPathsFromRoleConfig(roleConfigPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(roleConfigPath, "utf8"));
    if (Array.isArray(parsed?.boundaries?.allowed_write_paths)) {
      return parsed.boundaries.allowed_write_paths;
    }
    if (Array.isArray(parsed?.allowed_write_paths)) {
      return parsed.allowed_write_paths;
    }
  } catch {
    // Ignore malformed task role config and fall back to static manifest.
  }
  return null;
}

function resolveManifestRoleWritePaths(worktreeRoot, effectiveRole) {
  if (!effectiveRole || effectiveRole === "coordinator") {
    return null;
  }
  const manifestCandidate = fs.existsSync(
    path.join(worktreeRoot, ".agents/specs/task_manifest.json"),
  )
    ? path.join(worktreeRoot, ".agents/specs/task_manifest.json")
    : path.join(SCRIPT_REPO_ROOT, ".agents/specs/task_manifest.json");
  if (!fs.existsSync(manifestCandidate)) {
    return null;
  }
  const manifest = JSON.parse(fs.readFileSync(manifestCandidate, "utf8"));
  const roleSpec = manifest.roles?.[effectiveRole];
  if (roleSpec && Array.isArray(roleSpec.allowed_write_paths)) {
    return { source: "manifest", paths: roleSpec.allowed_write_paths };
  }
  return null;
}

function resolveEffectiveAllowedWritePaths(worktreeRoot, effectiveRole) {
  const roleConfigPath = resolveTaskRoleConfigPath(worktreeRoot);
  if (roleConfigPath) {
    const taskPaths = readAllowedPathsFromRoleConfig(roleConfigPath);
    if (taskPaths) {
      return { source: "task_role", paths: taskPaths };
    }
  }
  return resolveManifestRoleWritePaths(worktreeRoot, effectiveRole);
}

function isAgentReportTarget(targetAbs) {
  if (!process.env.PCR_AGENT_REPORT_PATH) return false;
  return path.resolve(process.env.PCR_AGENT_REPORT_PATH) === targetAbs;
}

function isSelfRoleTampering(effectiveRel, targetAbs, worktreeRoot, activeRoleSet) {
  if (!activeRoleSet) return false;
  if (/^\.agents\/harness\/runs\/[^/]+\/role\.json$/.test(effectiveRel)) return true;
  if (effectiveRel.startsWith(".agents/harness/roles/")) return true;
  const activeCfg = resolveTaskRoleConfigPath(worktreeRoot);
  return Boolean(activeCfg && path.resolve(activeCfg) === targetAbs);
}

let telemetryTool = "";

function emit(decision, reason) {
  const out = reason ? { decision, reason } : { decision };
  if (decision === "deny") {
    // Policy name only (text before the first colon); the command and paths are never recorded.
    const policy = String(reason ?? "")
      .split(":")[0]
      .slice(0, 60);
    recordGateEvent({
      source: "guard",
      gate: "pre-tool",
      status: "deny",
      policy,
      tool: telemetryTool,
    });
  }
  process.stdout.write(`${JSON.stringify(out)}\n`);
  process.exit(0);
}

let rawInput = "";
for await (const chunk of process.stdin) {
  rawInput += chunk;
}

if (!rawInput.trim()) {
  emit("allow");
}

let payload;
try {
  payload = JSON.parse(rawInput);
} catch {
  emit("deny", "Harness Policy: Malformed hook payload (fail-closed).");
}
if (!payload || typeof payload !== "object") {
  emit("deny", "Harness Policy: Invalid hook payload structure (fail-closed).");
}

const toolName = (payload?.toolCall?.name ?? "").toLowerCase();
telemetryTool = toolName.slice(0, 40);
const args = payload?.toolCall?.args ?? {};
const cwd = payload?.cwd || SCRIPT_REPO_ROOT;
const WORKTREE_ROOT = resolveWorktreeRoot(cwd);

let activeRole = process.env.PCR_AGENT_ROLE || null;
const roleFile = path.join(WORKTREE_ROOT, ".swarm_role");
if (!activeRole && fs.existsSync(roleFile)) {
  activeRole = fs.readFileSync(roleFile, "utf8").trim();
}

const CMD_START = String.raw`(?:^|[;&|(\x60]\s*|\$\(\s*|(?:sh|bash|zsh)\s+(?:-[a-zA-Z]+\s+)*["']\s*)`;

// 1. Gate run_command
if (toolName === "run_command") {
  const rawCmd = String(args.CommandLine ?? "");
  const shellSurface = stripCommitMessageLiterals(stripNonShellHeredocs(rawCmd));

  const gitHookBypassRe = new RegExp(
    `${CMD_START}(?:env\\s+|command\\s+)?git\\b(?:\\s+-[Cc]\\s+\\S+)*\\s+(?:commit|merge|cherry-pick|push|am|rebase)\\b[^\\n;&|]*(?:\\s--no-verify\\b|\\s-[a-zA-Z]*n[a-zA-Z]*\\b)`,
    "m",
  );
  if (
    gitHookBypassRe.test(shellSurface) ||
    new RegExp(`${CMD_START}HUSKY=0\\b`, "m").test(shellSurface)
  ) {
    emit(
      "deny",
      "Harness Policy: Bypassing Git hooks with --no-verify / -n is strictly prohibited.",
    );
  }

  const passNoTestsRe = new RegExp(
    `${CMD_START}(?:pnpm|npm|npx|yarn|vitest|node)\\b[^\\n;&|]*\\s--passWithNoTests\\b`,
    "m",
  );
  if (passNoTestsRe.test(shellSurface)) {
    emit(
      "deny",
      "Harness Policy: Running vitest --passWithNoTests to obtain a vacuous green pass is prohibited.",
    );
  }

  const selfGrantRefereeRe = new RegExp(
    `${CMD_START}(?:export\\s+|env\\s+)?PCR_ALLOW_REFEREE_EDIT\\s*=`,
    "m",
  );
  if (selfGrantRefereeRe.test(shellSurface)) {
    emit(
      "deny",
      "Harness Security: Agents cannot self-grant PCR_ALLOW_REFEREE_EDIT in shell commands.",
    );
  }

  const makeUnlockRe = new RegExp(
    `${CMD_START}(?:env\\s+|command\\s+)?make\\b[^\\n;&|]*\\bunlock-referee\\b`,
    "m",
  );
  const mintScriptRe = new RegExp(
    `${CMD_START}(?:env\\s+|command\\s+)?(?:node|tsx|bun)\\b[^\\n;&|]*referee-unlock-token\\.mjs[^\\n;&|]*\\bissue\\b`,
    "m",
  );
  const TOKEN_OR_KEY_TARGET = String.raw`["']?[^\s"'&|;]*(?:\.referee_unlock_token\.json|\.pcr_referee_hmac_key)["']?`;
  const KEY_ONLY_TARGET = String.raw`["']?[^\s"'&|;]*\.pcr_referee_hmac_key["']?`;
  const tokenOrKeyWriteRe = new RegExp(
    String.raw`(?:>{1,2}\|?\s*${TOKEN_OR_KEY_TARGET}|\btee\b(?:\s+-[a-zA-Z]+)*\s+${TOKEN_OR_KEY_TARGET}|(?:sed|perl)\s+-[a-zA-Z]*i[^\n;&|]*\s${TOKEN_OR_KEY_TARGET}|${CMD_START}(?:env\s+|command\s+)?(?:cp|mv|rm|unlink|touch|truncate|chmod|ln|dd|install)\b[^\n;&|]*\s${TOKEN_OR_KEY_TARGET})`,
    "m",
  );
  const readHmacKeyRe = new RegExp(
    `${CMD_START}(?:env\\s+|command\\s+)?(?:cat|head|tail|less|more|base64|xxd|hexdump|od|strings)\\b[^\\n;&|]*\\s${KEY_ONLY_TARGET}`,
    "m",
  );
  if (
    makeUnlockRe.test(shellSurface) ||
    mintScriptRe.test(shellSurface) ||
    tokenOrKeyWriteRe.test(shellSurface) ||
    readHmacKeyRe.test(shellSurface)
  ) {
    emit(
      "deny",
      'Harness Security: Agents cannot mint, modify, or read referee unlock tokens/HMAC keys; ask the user to run "make unlock-referee" in their host terminal.',
    );
  }

  // Only actual write/modify destinations count so read-only grep/ls/cat/diff commands stay allowed.
  const refereeWriteRe = new RegExp(
    String.raw`(?:>{1,2}\|?\s*${PROTECTED_TARGET}|\btee\b(?:\s+-[a-zA-Z]+)*\s+${PROTECTED_TARGET}|(?:sed|perl)\s+-[a-zA-Z]*i[^\n;&|]*\s${PROTECTED_TARGET}|${CMD_START}(?:env\s+|command\s+)?(?:rm|unlink|truncate|touch|chmod)\b[^\n;&|]*\s${PROTECTED_TARGET}|${CMD_START}(?:env\s+|command\s+)?(?:cp|mv|install|ln)\b[^\n;&|]*\s${PROTECTED_TARGET}\s*(?:$|[;&|])|${CMD_START}(?:env\s+|command\s+)?git\b(?:\s+-[Cc]\s+\S+)*\s+(?:checkout|restore)\b[^\n;&|]*\s${PROTECTED_TARGET})`,
    "m",
  );
  if (refereeWriteRe.test(shellSurface)) {
    emit(
      "deny",
      "Harness Referee Lock: Shell modification of frozen contracts, hooks, rules, or gate scripts is prohibited.",
    );
  }

  const anyPushRe = new RegExp(
    `${CMD_START}(?:env\\s+|command\\s+)?git\\b(?:\\s+-[Cc]\\s+\\S+)*\\s+push\\b`,
    "m",
  );
  if (process.env.PCR_UNATTENDED === "1" && anyPushRe.test(shellSurface)) {
    emit("deny", "Harness Policy: git push is strictly prohibited in unattended mode.");
  }

  const forcePushRe = new RegExp(
    `${CMD_START}(?:env\\s+|command\\s+)?git\\b(?:\\s+-[Cc]\\s+\\S+)*\\s+push\\b[^\\n;&|]*\\s(?:-f|--force|--force-with-lease)\\b`,
    "m",
  );
  if (forcePushRe.test(shellSurface)) {
    emit("deny", "Harness Policy: Force pushing is prohibited.");
  }

  const deleteAuthoritativeRe = new RegExp(
    `${CMD_START}rm\\s+-[a-zA-Z]*r[a-zA-Z]*\\s+[^\\n]*\\b(?:contracts|packages\\/contracts|docs\\/prd\\.md|docs\\/sdd\\.md)\\b`,
    "m",
  );
  if (deleteAuthoritativeRe.test(shellSurface)) {
    emit(
      "deny",
      "Harness Policy: Deleting authoritative contracts or baseline docs is prohibited.",
    );
  }

  emit("allow");
}

// 2. Gate write_file / edit_file
if (toolName === "write_file" || toolName === "edit_file") {
  const targetAbs = path.resolve(cwd, String(args.Path ?? ""));
  if (
    targetAbs.endsWith(".referee_unlock_token.json") ||
    targetAbs.endsWith(".pcr_referee_hmac_key")
  ) {
    emit(
      "deny",
      'Harness Security: Agents cannot write referee unlock tokens or HMAC keys; ask the user to run "make unlock-referee" in their host terminal.',
    );
  }

  const relToWorktree = path.relative(WORKTREE_ROOT, targetAbs).replace(/\\/g, "/");
  const relToScriptRepo = path.relative(SCRIPT_REPO_ROOT, targetAbs).replace(/\\/g, "/");
  let effectiveRel = !relToWorktree.startsWith("..") ? relToWorktree : relToScriptRepo;
  let effectiveRole = activeRole;

  const isRefereeUnlocked =
    process.env.PCR_ALLOW_REFEREE_EDIT === "1" || hasValidHostRefereeToken(WORKTREE_ROOT);

  if (!isRefereeUnlocked) {
    if (isProtectedRefereePath(effectiveRel)) {
      emit(
        "deny",
        `Harness Referee Lock: "${effectiveRel}" is write-locked by default. Ask the user to run "make unlock-referee TTL_MIN=10" in their host terminal.`,
      );
    }
    if (isSelfRoleTampering(effectiveRel, targetAbs, WORKTREE_ROOT, Boolean(effectiveRole))) {
      emit(
        "deny",
        `Harness Role Lock: Active role "${effectiveRole}" cannot modify role boundary definitions ("${effectiveRel}").`,
      );
    }
    if (
      (effectiveRel.startsWith("eval/") || effectiveRel.startsWith("evals/")) &&
      effectiveRole &&
      effectiveRole !== "verifier" &&
      effectiveRole !== "testbench" &&
      effectiveRole !== "architect" &&
      effectiveRole !== "coordinator"
    ) {
      emit(
        "deny",
        `Harness Referee Lock: Role "${effectiveRole}" may not edit "${effectiveRel}" without verifier/testbench scope or host referee unlock.`,
      );
    }
  }

  const worktreeMatch = effectiveRel.match(/^\.worktrees\/([^/]+)\/(.+)$/);
  if (worktreeMatch) {
    effectiveRole = worktreeMatch[1];
    effectiveRel = worktreeMatch[2];
  }

  if (!isAgentReportTarget(targetAbs)) {
    const scopeSpec = resolveEffectiveAllowedWritePaths(WORKTREE_ROOT, effectiveRole);
    if (scopeSpec) {
      const allowed = scopeSpec.paths.some((prefix) =>
        matchesAllowedWritePrefix(effectiveRel, prefix),
      );
      if (!allowed) {
        emit(
          "deny",
          `Harness Write-Scope Lock: Role "${effectiveRole ?? "task"}" (${scopeSpec.source}) is not permitted to modify "${effectiveRel}". Allowed paths: ${scopeSpec.paths.join(", ")}`,
        );
      }
    }
  }

  const textToWrite = String(args.Content ?? args.Replacement ?? "");
  if (effectiveRel.startsWith("ios/ShareExtension/")) {
    for (const bad of ["import WebKit", "import Vision", "import SQLite3", "import SQLCipher"]) {
      if (textToWrite.includes(bad)) {
        emit(
          "deny",
          `Harness Sandbox Lock: "${bad}" is banned inside ios/ShareExtension/ (<=15MB RAM & 0xdead10cc prevention).`,
        );
      }
    }
  }
  if (/\.(swift|ts|tsx|py)$/.test(effectiveRel) && textToWrite.includes("VNRecognizeTextRequest")) {
    emit(
      "deny",
      "Harness Out-of-Scope Lock: Local screenshot OCR (VNRecognizeTextRequest) is excluded by PRD.",
    );
  }
  if (
    (effectiveRel.startsWith("apps/server/src/modules/editorial/") ||
      effectiveRel.startsWith("apps/server/src/modules/llm-substrate/") ||
      effectiveRel.startsWith("apps/server/src/modules/tts-substrate/")) &&
    /\b(?:userId|user_id)\b/.test(textToWrite)
  ) {
    emit(
      "deny",
      "Harness ZDR Lock: Editorial/LLM/TTS substrate must never reference real userId or user_id.",
    );
  }
  if (effectiveRel === "apps/server/src/entry/bff.ts") {
    const stripped = textToWrite.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
    if (/\/v2\/ops\b/.test(stripped)) {
      emit(
        "deny",
        "Harness Production Gateway Lock: apps/server/src/entry/bff.ts must never register /v2/ops routes.",
      );
    }
  }
}

emit("allow");
