#!/usr/bin/env node
/**
 * Fast Pre-Commit Compile & Static Check (`make precheck`).
 * Clears all cross-file TypeScript/Biome and Swift 6 (`Codable`, visibility, concurrency) compile
 * errors in seconds BEFORE invoking a single `git commit` with full Simulator test execution.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  collectDirtyFiles,
  resolveIosLayout,
  runIosSimulatorFreeCompileChecks,
  runIosStaticChecks,
  runStep,
} from "./lib/toolchain-exec.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const filesIdx = process.argv.indexOf("--files");
const explicitFilesArg = filesIdx >= 0 ? process.argv[filesIdx + 1] : null;
const dryRun = process.argv.includes("--dry-run");

const IGNORED_PREFIXES = ["docs/architecture/", "docs/prd/"];

const dirty = collectDirtyFiles(ROOT, {
  explicitFilesArg,
  ignoredPrefixes: IGNORED_PREFIXES,
});
if (dirty.length === 0) {
  console.log("[Precheck] Working tree clean; nothing to compile-check.");
  process.exit(0);
}

const hasTsWorkspace = dirty.some(
  (f) =>
    f.startsWith("packages/") ||
    f.startsWith("apps/") ||
    f === "package.json" ||
    f === "pnpm-workspace.yaml" ||
    f === "turbo.json" ||
    f === "biome.json",
);
const hasManagedScripts = dirty.some(
  (f) => (f.startsWith("scripts/") && /\.(?:mjs|js|ts)$/.test(f)) || f === "biome.json",
);
const hasIos = dirty.some((f) => f.startsWith("ios/") || f.startsWith("apps/ios/"));
const hasRouteSurface = dirty.some(
  (f) =>
    f.startsWith("packages/contracts/") ||
    f.startsWith("apps/server/") ||
    f.startsWith("apps/admin-web/") ||
    f.startsWith("apps/testbench/") ||
    f.startsWith("ios/") ||
    f === "scripts/verify-api-route-alignment.mjs",
);

const planned = ["redlines"];
if (hasManagedScripts) planned.push("scripts-lint");
if (hasTsWorkspace) planned.push("ts-lint-typecheck");
if (hasRouteSurface) planned.push("api-route-alignment");
if (hasIos) planned.push("ios-compile-only");

console.log(`[Precheck] files=${dirty.length} -> stages=[${planned.join(", ")}]`);
if (dryRun) {
  process.exit(0);
}

let ok = true;
if (
  !runStep(
    "Test & Architecture Guardrails",
    process.execPath,
    ["scripts/verify-test-guardrails.mjs"],
    { cwd: ROOT },
  )
) {
  ok = false;
}

const existingDirty = dirty.filter((f) => fs.existsSync(path.join(ROOT, f)));
if (existingDirty.length > 0) {
  const fullRedline = existingDirty.some(
    (f) => f.startsWith("contracts/") || f === "docker-compose.yml" || f.endsWith("Dockerfile"),
  );
  const redlineArgs = fullRedline
    ? ["scripts/lint-redlines.mjs"]
    : ["scripts/lint-redlines.mjs", "--files", existingDirty.join(",")];
  if (!runStep("Redlines Fast Scan", process.execPath, redlineArgs, { cwd: ROOT })) {
    ok = false;
  }
}

if (hasManagedScripts) {
  if (
    !runStep("Managed Scripts Biome Check", "pnpm", ["exec", "turbo", "run", "//#lint:scripts"], {
      cwd: ROOT,
    })
  ) {
    ok = false;
  }
}

if (hasTsWorkspace) {
  const turboArgs =
    explicitFilesArg === null
      ? ["exec", "turbo", "run", "lint", "typecheck", "--affected"]
      : ["exec", "turbo", "run", "lint", "typecheck"];
  if (!runStep("Workspace Lint & TypeScript Check", "pnpm", turboArgs, { cwd: ROOT })) {
    ok = false;
  }
}

if (hasRouteSurface) {
  if (
    !runStep(
      "Contract-Server-Consumer Route Alignment",
      process.execPath,
      ["scripts/verify-api-route-alignment.mjs"],
      { cwd: ROOT },
    )
  ) {
    ok = false;
  }
}

const iosLayout = resolveIosLayout(ROOT);
if (hasIos && iosLayout.exists) {
  if (
    !runIosStaticChecks({
      repoRoot: ROOT,
      iosDir: iosLayout.iosDir,
      iosRelPrefix: iosLayout.iosRelPrefix,
    })
  ) {
    ok = false;
  }
  if (
    !runIosSimulatorFreeCompileChecks({
      iosDir: iosLayout.iosDir,
      projectYmlPath: iosLayout.projectYmlPath,
    })
  ) {
    ok = false;
  }
}

if (!ok) {
  process.exit(1);
}
