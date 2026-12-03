#!/usr/bin/env node
/**
 * Shared Toolchain Execution & iOS Build Argument Substrate.
 * Single source of truth for timed step execution, Git staged/dirty file collection,
 * XcodeGen cache flags, SwiftLint/swift-format targets, and xcodebuild common arguments
 * across precheck-compile, run-worktree-fast-gate, run-gate, and verify-ios-cn-binary.sh.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const IOS_PROJECT_NAME = "PostCommentsReader.xcodeproj";
export const IOS_DERIVED_DATA_REL = "DerivedData";
export const IOS_GENERIC_SIM_DESTINATION = "generic/platform=iOS Simulator";
export const IOS_SWIFT_FORMAT_DIRS = ["SharedKit", "IngestKit", "ShareExtension", "App", "Tests"];
export const DEFAULT_DUAL_IOS_SCHEMES = ["PostCommentsReaderCN", "PostCommentsReaderIntl"];
export const DEFAULT_SINGLE_IOS_SCHEME = ["PostCommentsReader"];

const MAX_STEP_BUFFER_BYTES = 32 * 1024 * 1024;
const DEFAULT_TAIL_LINES = 40;
const DEFAULT_FALLBACK_SIMULATOR = "iPhone 18 Pro";

const PREFERRED_SIMULATORS_BY_ROLE = {
  "ios-ingest": ["iPhone 18 Pro", "iPhone 17 Pro", "iPhone 17"],
  "ios-audio": ["iPhone 17", "iPhone 17e", "iPhone Air", "iPhone 18 Pro"],
};
const FALLBACK_SIMULATOR_ORDER = ["iPhone 18 Pro Max", "iPhone 18 Pro", "iPhone 17", "iPhone Air"];

export function resolveWorktreeRoot(startDir, fallbackRoot) {
  let curr = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(curr, ".git"))) {
      return curr;
    }
    const parent = path.dirname(curr);
    if (parent === curr) break;
    curr = parent;
  }
  return fallbackRoot ? path.resolve(fallbackRoot) : path.resolve(startDir);
}

export function parseCsvFileList(rawArg) {
  return String(rawArg)
    .split(",")
    .map((entry) => entry.trim().replace(/\\/g, "/"))
    .filter(Boolean);
}

export function collectStagedFiles(cwd, { explicitFilesArg = null, env = process.env } = {}) {
  if (explicitFilesArg !== null) {
    return parseCsvFileList(explicitFilesArg);
  }
  const res = spawnSync("git", ["diff", "--cached", "--name-only", "--diff-filter=ACMRD"], {
    cwd,
    encoding: "utf8",
    env,
  });
  if (res.status !== 0) {
    return [];
  }
  return (res.stdout || "")
    .split("\n")
    .map((line) => line.trim().replace(/\\/g, "/"))
    .filter(Boolean);
}

function parsePorcelainPath(line, ignoredPrefixes) {
  if (line.length < 4) return null;
  const raw = line.slice(3).trim();
  const target = raw.includes(" -> ") ? raw.split(" -> ").pop().trim() : raw;
  const rel = target.replace(/^"|"$/g, "").replace(/\\/g, "/");
  if (!rel || ignoredPrefixes.some((prefix) => rel.startsWith(prefix))) {
    return null;
  }
  return rel;
}

export function collectDirtyFiles(
  cwd,
  { explicitFilesArg = null, ignoredPrefixes = [], env = process.env } = {},
) {
  if (explicitFilesArg !== null) {
    return parseCsvFileList(explicitFilesArg);
  }
  const res = spawnSync("git", ["status", "--porcelain", "--untracked-files=all"], {
    cwd,
    encoding: "utf8",
    env,
  });
  if (res.status !== 0) {
    return [];
  }
  const files = (res.stdout || "")
    .split("\n")
    .map((line) => parsePorcelainPath(line, ignoredPrefixes))
    .filter(Boolean);
  return [...new Set(files)];
}

export function denoiseXcodeLog(raw) {
  const keyLines = String(raw)
    .split("\n")
    .filter((line) =>
      /(\berror:|\bfatal error:|Test Case .* failed|✘ Test .* failed|XCTAssert|Executed \d+ tests|BUILD FAILED|TEST FAILED)/i.test(
        line,
      ),
    );
  if (keyLines.length > 0) {
    return keyLines.slice(0, 40).join("\n");
  }
  return String(raw).split("\n").slice(-35).join("\n");
}

function formatStepFailure(combined, tailLines, formatFailure) {
  if (formatFailure) {
    return formatFailure(combined);
  }
  return combined
    .split("\n")
    .map((line) => line.trimEnd())
    .filter(Boolean)
    .slice(-tailLines)
    .join("\n");
}

export function runStep(label, cmd, args, options = {}) {
  const {
    cwd = process.cwd(),
    tailLines = DEFAULT_TAIL_LINES,
    formatFailure = null,
    onComplete = null,
    env = process.env,
  } = options;
  const start = Date.now();
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: "utf8",
    env: { ...env, FORCE_COLOR: "0" },
    maxBuffer: MAX_STEP_BUFFER_BYTES,
  });
  const elapsedMs = Date.now() - start;
  const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`;

  if (onComplete) {
    onComplete({ label, elapsedMs, status: res.status, combined });
  }
  if (res.status === 0) {
    console.log(`[PASS] ${label} (${elapsedMs}ms)`);
    return true;
  }

  console.error(`[FAIL] ${label} (${elapsedMs}ms, exit=${res.status})`);
  console.error(formatStepFailure(combined, tailLines, formatFailure));
  return false;
}

export function resolveIosLayout(repoRoot) {
  const appsIosYml = path.join(repoRoot, "apps/ios/project.yml");
  const projectYmlPath = fs.existsSync(appsIosYml)
    ? appsIosYml
    : path.join(repoRoot, "ios/project.yml");
  const iosDir = path.dirname(projectYmlPath);
  const iosRelPrefix = path.relative(repoRoot, iosDir).replace(/\\/g, "/");
  return {
    exists: fs.existsSync(projectYmlPath),
    iosDir,
    projectYmlPath,
    iosRelPrefix,
  };
}

export function resolveSpmCacheDir(env = process.env) {
  const configured = env.PCR_SPM_CACHE_DIR?.trim();
  return configured || path.join(os.homedir(), "Library/Caches/pcr-spm");
}

export function resolveIosUnitSchemes(projectYmlPath) {
  const raw = fs.readFileSync(projectYmlPath, "utf8");
  const hasCn = /^\s{2}PostCommentsReaderCN\s*:/m.test(raw);
  const hasIntl = /^\s{2}PostCommentsReaderIntl\s*:/m.test(raw);
  if (hasCn && hasIntl) {
    return [...DEFAULT_DUAL_IOS_SCHEMES];
  }
  return [...DEFAULT_SINGLE_IOS_SCHEME];
}

function extractAvailableIphoneNames(parsed) {
  return Object.entries(parsed?.devices ?? {})
    .filter(([runtime]) => runtime.includes("iOS"))
    .flatMap(([, list]) => (Array.isArray(list) ? list : []))
    .filter(
      (device) => Boolean(device?.isAvailable) && String(device?.name ?? "").startsWith("iPhone"),
    )
    .map((device) => String(device.name));
}

export function resolveAvailableSimulatorName(role = null, env = process.env) {
  const explicitSim = env.IOS_SIM_NAME?.trim();
  if (explicitSim) return explicitSim;

  const preferredList = PREFERRED_SIMULATORS_BY_ROLE[role ?? ""] ?? FALLBACK_SIMULATOR_ORDER;
  const simRes = spawnSync("xcrun", ["simctl", "list", "devices", "available", "-j"], {
    encoding: "utf8",
    env,
  });
  if (simRes.status !== 0) {
    return DEFAULT_FALLBACK_SIMULATOR;
  }

  try {
    const availableNames = extractAvailableIphoneNames(JSON.parse(simRes.stdout));
    const preferredMatch = preferredList.find((candidate) => availableNames.includes(candidate));
    return preferredMatch ?? availableNames[0] ?? DEFAULT_FALLBACK_SIMULATOR;
  } catch {
    // simctl JSON output malformed; fall back to default simulator name
    return DEFAULT_FALLBACK_SIMULATOR;
  }
}

export function buildSwiftLintArgs() {
  return ["lint", "--strict", "--quiet"];
}

export function buildSwiftFormatArgs(iosRelPrefix = "ios") {
  return [
    "swift-format",
    "lint",
    "--strict",
    "--recursive",
    ...IOS_SWIFT_FORMAT_DIRS.map((dir) => `${iosRelPrefix}/${dir}`),
  ];
}

export function buildXcodegenArgs() {
  return ["generate", "--use-cache", "--quiet"];
}

export function buildXcodebuildArgs({
  action,
  scheme,
  destination,
  spmCacheDir = resolveSpmCacheDir(),
  derivedDataPath = IOS_DERIVED_DATA_REL,
  extraArgs = [],
}) {
  return [
    action,
    "-project",
    IOS_PROJECT_NAME,
    "-scheme",
    scheme,
    "-destination",
    destination,
    "-derivedDataPath",
    derivedDataPath,
    "-clonedSourcePackagesDirPath",
    spmCacheDir,
    // Build-tool plugin (swift-openapi-generator, D-I); owner-approved.
    "-skipPackagePluginValidation",
    "CODE_SIGNING_ALLOWED=NO",
    "-quiet",
    ...extraArgs,
  ];
}

export function runIosStaticChecks({
  repoRoot,
  iosDir,
  iosRelPrefix = "ios",
  xcodegenLabel = "iOS XcodeGen Sync",
  onComplete = null,
}) {
  let ok = true;
  if (
    !runStep("iOS SwiftLint Strict", "swiftlint", buildSwiftLintArgs(), { cwd: iosDir, onComplete })
  ) {
    ok = false;
  }
  if (
    !runStep("iOS Swift-Format Strict", "xcrun", buildSwiftFormatArgs(iosRelPrefix), {
      cwd: repoRoot,
      onComplete,
    })
  ) {
    ok = false;
  }
  if (!runStep(xcodegenLabel, "xcodegen", buildXcodegenArgs(), { cwd: iosDir, onComplete })) {
    ok = false;
  }
  return ok;
}

export function runIosSimulatorFreeCompileChecks({
  iosDir,
  projectYmlPath,
  spmCacheDir = resolveSpmCacheDir(),
  labelSuffix = "",
  onComplete = null,
}) {
  let ok = true;
  for (const scheme of resolveIosUnitSchemes(projectYmlPath)) {
    const label = `iOS Generic Simulator Build-For-Testing [${scheme}]${labelSuffix}`;
    const args = buildXcodebuildArgs({
      action: "build-for-testing",
      scheme,
      destination: IOS_GENERIC_SIM_DESTINATION,
      spmCacheDir,
    });
    if (
      !runStep(label, "xcodebuild", args, {
        cwd: iosDir,
        formatFailure: denoiseXcodeLog,
        onComplete,
      })
    ) {
      ok = false;
    }
  }
  return ok;
}

function readCliFlag(argv, flag) {
  const idx = argv.indexOf(flag);
  return idx >= 0 ? argv[idx + 1] : null;
}

function runCli(argv) {
  const subcommand = argv[2];
  const iosDir = path.resolve(readCliFlag(argv, "--ios-dir") || "ios");

  if (subcommand === "xcodegen") {
    const ok = runStep("iOS XcodeGen Sync", "xcodegen", buildXcodegenArgs(), { cwd: iosDir });
    process.exit(ok ? 0 : 1);
  }
  if (subcommand === "ios-build") {
    const scheme = readCliFlag(argv, "--scheme");
    if (!scheme) {
      console.error("[FAIL] Missing --scheme for ios-build");
      process.exit(1);
    }
    const args = buildXcodebuildArgs({
      action: "build",
      scheme,
      destination: IOS_GENERIC_SIM_DESTINATION,
    });
    const ok = runStep(`iOS Simulator Build [${scheme}]`, "xcodebuild", args, {
      cwd: iosDir,
      formatFailure: denoiseXcodeLog,
    });
    process.exit(ok ? 0 : 1);
  }

  console.error(`[FAIL] Unknown toolchain-exec subcommand: "${subcommand ?? ""}"`);
  process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv);
}
