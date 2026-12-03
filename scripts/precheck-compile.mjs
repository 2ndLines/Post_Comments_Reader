#!/usr/bin/env node
/**
 * Fast Pre-Commit Compile & Static Check (`make precheck`).
 * Clears all cross-file TypeScript/Biome and Swift 6 (`Codable`, visibility, concurrency) compile
 * errors in seconds BEFORE invoking a single `git commit` with full Simulator test execution.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const filesIdx = process.argv.indexOf("--files");
const explicitFilesArg = filesIdx >= 0 ? process.argv[filesIdx + 1] : null;
const dryRun = process.argv.includes("--dry-run");

const IGNORED_PREFIXES = ["docs/architecture/", "docs/prd/"];

function parsePorcelainLine(line) {
  if (line.length < 4) return null;
  const raw = line.slice(3).trim();
  const target = raw.includes(" -> ") ? raw.split(" -> ").pop().trim() : raw;
  const rel = target.replace(/^"|"$/g, "").replace(/\\/g, "/");
  if (!rel || IGNORED_PREFIXES.some((prefix) => rel.startsWith(prefix))) {
    return null;
  }
  return rel;
}

function collectDirtyFiles() {
  if (explicitFilesArg !== null) {
    return explicitFilesArg
      .split(",")
      .map((s) => s.trim().replace(/\\/g, "/"))
      .filter(Boolean);
  }
  const res = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd: ROOT,
    encoding: "utf8",
  });
  if (res.status !== 0) return [];
  const files = (res.stdout || "").split("\n").map(parsePorcelainLine).filter(Boolean);
  return [...new Set(files)];
}

function runStep(label, cmd, args, cwd = ROOT) {
  const start = Date.now();
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    env: { ...process.env, FORCE_COLOR: "0" },
    maxBuffer: 32 * 1024 * 1024,
  });
  const ms = Date.now() - start;
  if (res.status === 0) {
    console.log(`[PASS] ${label} (${ms}ms)`);
    return true;
  }
  console.error(`[FAIL] ${label} (${ms}ms, exit=${res.status})`);
  const tail = `${res.stdout ?? ""}\n${res.stderr ?? ""}`
    .split("\n")
    .filter(Boolean)
    .slice(-40)
    .join("\n");
  console.error(tail);
  return false;
}

const dirty = collectDirtyFiles();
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
if (hasTsWorkspace) planned.push("ts-lint-typecheck");
if (hasRouteSurface) planned.push("api-route-alignment");
if (hasIos) planned.push("ios-compile-only");

console.log(`[Precheck] files=${dirty.length} -> stages=[${planned.join(", ")}]`);
if (dryRun) {
  process.exit(0);
}

let ok = true;
ok =
  runStep("Test & Architecture Guardrails", process.execPath, [
    "scripts/verify-test-guardrails.mjs",
  ]) && ok;
const existingDirty = dirty.filter((f) => fs.existsSync(path.join(ROOT, f)));
if (existingDirty.length > 0) {
  const fullRedline = existingDirty.some(
    (f) => f.startsWith("contracts/") || f === "docker-compose.yml" || f.endsWith("Dockerfile"),
  );
  ok =
    runStep(
      "Redlines Fast Scan",
      process.execPath,
      fullRedline
        ? ["scripts/lint-redlines.mjs"]
        : ["scripts/lint-redlines.mjs", "--files", existingDirty.join(",")],
    ) && ok;
}

if (hasTsWorkspace) {
  const turboArgs =
    explicitFilesArg === null
      ? ["exec", "turbo", "run", "lint", "typecheck", "--affected"]
      : ["exec", "turbo", "run", "lint", "typecheck"];
  ok = runStep("Workspace Lint & TypeScript Check", "pnpm", turboArgs) && ok;
}

if (hasRouteSurface) {
  ok =
    runStep("Contract-Server-Consumer Route Alignment", process.execPath, [
      "scripts/verify-api-route-alignment.mjs",
    ]) && ok;
}

if (hasIos && fs.existsSync(path.join(ROOT, "ios/project.yml"))) {
  const iosDir = path.join(ROOT, "ios");
  const spmCacheDir =
    process.env.PCR_SPM_CACHE_DIR?.trim() || path.join(os.homedir(), "Library/Caches/pcr-spm");
  ok = runStep("iOS SwiftLint Strict", "swiftlint", ["lint", "--strict", "--quiet"], iosDir) && ok;
  ok =
    runStep(
      "iOS Swift-Format Strict",
      "xcrun",
      [
        "swift-format",
        "lint",
        "--strict",
        "--recursive",
        "ios/SharedKit",
        "ios/IngestKit",
        "ios/ShareExtension",
        "ios/App",
        "ios/Tests",
      ],
      ROOT,
    ) && ok;
  ok =
    runStep("iOS XcodeGen Sync", "xcodegen", ["generate", "--use-cache", "--quiet"], iosDir) && ok;
  for (const scheme of ["PostCommentsReaderCN", "PostCommentsReaderIntl"]) {
    ok =
      runStep(
        `iOS Generic Simulator Build-For-Testing [${scheme}]`,
        "xcodebuild",
        [
          "build-for-testing",
          "-skipPackagePluginValidation",
          "-project",
          "PostCommentsReader.xcodeproj",
          "-scheme",
          scheme,
          "-destination",
          "generic/platform=iOS Simulator",
          "-derivedDataPath",
          "DerivedData",
          "-clonedSourcePackagesDirPath",
          spmCacheDir,
          "CODE_SIGNING_ALLOWED=NO",
          "-quiet",
        ],
        iosDir,
      ) && ok;
  }
}

if (!ok) {
  process.exit(1);
}
