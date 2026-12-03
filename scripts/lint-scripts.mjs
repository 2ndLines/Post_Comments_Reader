#!/usr/bin/env node
/**
 * Biome static lint & cognitive-complexity gate for non-legacy workspace scripts.
 * Default-on: automatically discovers every .mjs/.js/.ts under scripts/ (including scripts/lib/)
 * minus the frozen referee-locked legacy exclusion set below.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT_EXT_RE = /\.(?:mjs|js|ts)$/;

// Frozen referee-locked legacy scripts pending dedicated unlock-and-refactor pass.
// Never add new files or any scripts/lib/* entry here; delete entries as files are refactored.
export const LEGACY_SCRIPT_EXCLUSIONS = Object.freeze([
  "scripts/claude-code-hook.mjs",
  "scripts/harness/check-post-edit.mjs",
  "scripts/harness/circuit-breaker.mjs",
  "scripts/harness/gate-telemetry.mjs",
  "scripts/harness/guard-pre-tool.mjs",
  "scripts/harness/merge-queue.mjs",
  "scripts/harness/run-gate.mjs",
  "scripts/harness/score-risk.mjs",
  "scripts/harness/unattended-runner.mjs",
  "scripts/harness/validate-task-card.mjs",
  "scripts/harness/verify-anti-false-green.mjs",
  "scripts/harness/verify-red.mjs",
  "scripts/lint-redlines.mjs",
  "scripts/referee-unlock-token.mjs",
  "scripts/verify-api-route-alignment.mjs",
  "scripts/verify-test-guardrails.mjs",
  "scripts/verify-worktree-deliverable.mjs",
]);

function walkScriptFiles(rootDir, currentDir, out) {
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const absPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      walkScriptFiles(rootDir, absPath, out);
      continue;
    }
    if (entry.isFile() && SCRIPT_EXT_RE.test(entry.name)) {
      out.push(path.relative(rootDir, absPath).replace(/\\/g, "/"));
    }
  }
}

function validateExclusions(rootDir, exclusions) {
  for (const rel of exclusions) {
    if (rel.startsWith("scripts/lib/")) {
      throw new Error(`[SCRIPTS_LIB_CANNOT_BE_EXCLUDED] ${rel}`);
    }
    if (!fs.existsSync(path.join(rootDir, rel))) {
      throw new Error(`[STALE_LEGACY_EXCLUSION] ${rel} no longer exists`);
    }
  }
}

export function collectManagedScriptFiles(rootDir = ROOT, exclusions = LEGACY_SCRIPT_EXCLUSIONS) {
  validateExclusions(rootDir, exclusions);
  const scriptsDir = path.join(rootDir, "scripts");
  if (!fs.existsSync(scriptsDir)) return [];
  const excludedSet = new Set(exclusions);
  const discovered = [];
  walkScriptFiles(rootDir, scriptsDir, discovered);
  return discovered.filter((rel) => !excludedSet.has(rel)).sort();
}

function main() {
  const writeMode = process.argv.includes("--write");
  const printFiles = process.argv.includes("--print-files");
  const files = collectManagedScriptFiles(ROOT, LEGACY_SCRIPT_EXCLUSIONS);
  if (printFiles) {
    process.stdout.write(`${files.join("\n")}\n`);
    return;
  }
  if (files.length === 0) {
    console.log("[lint:scripts] No managed script files found.");
    return;
  }
  const biomeArgs = ["exec", "biome", "check"];
  if (writeMode) biomeArgs.push("--write");
  biomeArgs.push(...files);
  const res = spawnSync("pnpm", biomeArgs, { cwd: ROOT, stdio: "inherit" });
  process.exit(res.status ?? 1);
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  main();
}
