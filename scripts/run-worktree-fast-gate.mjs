#!/usr/bin/env node
/**
 * Linked Git Worktree Fast Pre-Commit Gate (`Workspace: "share"`).
 * Runs fast incremental redline checks, lint/typecheck/unit tests for touched TS packages,
 * and Simulator-free `xcodebuild build-for-testing` across `PostCommentsReaderCN` and
 * `PostCommentsReaderIntl` so parallel subagents commit safely without Simulator contention.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  collectStagedFiles,
  resolveIosLayout,
  resolveWorktreeRoot,
  runIosSimulatorFreeCompileChecks,
  runIosStaticChecks,
  runStep,
} from "./lib/toolchain-exec.mjs";

const FALLBACK_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = resolveWorktreeRoot(process.cwd(), FALLBACK_ROOT);
const filesIdx = process.argv.indexOf("--files");
const explicitFilesArg = filesIdx >= 0 ? process.argv[filesIdx + 1] : null;
const dryRun = process.argv.includes("--dry-run");

const PACKAGE_ROOT_FILES = new Set([
  "package.json",
  "pnpm-workspace.yaml",
  "turbo.json",
  "biome.json",
]);

const WORKTREE_PREFIX_RULES = [
  { prefixes: ["packages/", "contracts/"], check: "packages" },
  {
    prefixes: [
      "apps/server/",
      "config/",
      "packages/contracts/",
      "packages/config-schema/",
      "packages/canonical-spec/",
    ],
    check: "server",
  },
  { prefixes: ["apps/admin-web/", "packages/ui/", "packages/contracts/"], check: "admin-web" },
  {
    prefixes: [
      "apps/testbench/",
      "evals/",
      "config/",
      "packages/contracts/",
      "packages/config-schema/",
      "packages/ui/",
    ],
    check: "testbench",
  },
  {
    prefixes: ["ios/", "apps/ios/", "packages/canonical-spec/vectors/"],
    check: "ios-compile-only",
  },
];

function addChecksForFile(file, checks) {
  if (PACKAGE_ROOT_FILES.has(file)) {
    checks.add("packages");
    checks.add("server");
    checks.add("admin-web");
    checks.add("testbench");
    return;
  }
  for (const rule of WORKTREE_PREFIX_RULES) {
    if (rule.prefixes.some((prefix) => file.startsWith(prefix))) {
      checks.add(rule.check);
    }
  }
}

function classifyWorktreeChecks(files) {
  const checks = new Set(["redlines"]);
  for (const file of files) {
    addChecksForFile(file, checks);
  }
  return checks;
}

const stagedFiles = collectStagedFiles(ROOT, { explicitFilesArg });
if (stagedFiles.length === 0) {
  console.error("[FAIL] Worktree Fast Gate: zero staged files detected (empty commit blocked).");
  process.exit(1);
}

const checks = classifyWorktreeChecks(stagedFiles);
console.log(
  `[Worktree Fast Gate] staged=${stagedFiles.length} -> checks=[${[...checks].join(", ")}] (simulator-free)`,
);

if (dryRun) {
  process.exit(0);
}

let ok = true;

const needsFullRedlines = stagedFiles.some(
  (f) => f.startsWith("contracts/") || f === "docker-compose.yml" || f.endsWith("Dockerfile"),
);
const redlineArgs = needsFullRedlines
  ? ["scripts/lint-redlines.mjs"]
  : ["scripts/lint-redlines.mjs", "--files", stagedFiles.join(",")];
if (
  !runStep("Incremental Redlines & Contracts", process.execPath, redlineArgs, {
    cwd: ROOT,
    tailLines: 35,
  })
) {
  ok = false;
}
if (
  !runStep(
    "Test & Architecture Guardrails",
    process.execPath,
    ["scripts/verify-test-guardrails.mjs"],
    {
      cwd: ROOT,
      tailLines: 35,
    },
  )
) {
  ok = false;
}

const WORKTREE_TS_SPECS = [
  { check: "packages", probe: "packages/contracts/package.json", filter: "./packages/*" },
  { check: "server", probe: "apps/server/package.json", filter: "...@pcr/server" },
  { check: "admin-web", probe: "apps/admin-web/package.json", filter: "@pcr/admin-web" },
  {
    check: "testbench",
    probe: "apps/testbench/runner/package.json",
    filter: "@pcr/testbench-runner",
  },
];

function buildWorktreeTurboArgs(activeChecks, staged) {
  const filters = WORKTREE_TS_SPECS.filter(
    (spec) => activeChecks.has(spec.check) && fs.existsSync(path.join(ROOT, spec.probe)),
  ).map((spec) => spec.filter);
  const needsTbWeb =
    activeChecks.has("testbench") &&
    fs.existsSync(path.join(ROOT, "apps/testbench/web/package.json")) &&
    staged.some(
      (f) =>
        f.startsWith("apps/testbench/web/") ||
        f.startsWith("packages/ui/") ||
        PACKAGE_ROOT_FILES.has(f),
    );
  if (needsTbWeb) filters.push("@pcr/testbench-web");
  if (filters.length === 0) return null;
  return [
    "exec",
    "turbo",
    "run",
    "lint",
    "typecheck",
    "test",
    ...filters.flatMap((f) => ["--filter", f]),
  ];
}

const worktreeTurboArgs = buildWorktreeTurboArgs(checks, stagedFiles);
if (worktreeTurboArgs) {
  if (
    !runStep("Turborepo Incremental Lint, Typecheck & Tests", "pnpm", worktreeTurboArgs, {
      cwd: ROOT,
      tailLines: 35,
    })
  ) {
    ok = false;
  }
}

if (
  checks.has("packages") ||
  checks.has("server") ||
  checks.has("admin-web") ||
  checks.has("testbench") ||
  checks.has("ios-compile-only")
) {
  if (
    !runStep(
      "Contract-Server-Consumer Route Alignment",
      process.execPath,
      ["scripts/verify-api-route-alignment.mjs"],
      { cwd: ROOT, tailLines: 35 },
    )
  ) {
    ok = false;
  }
}

const iosLayout = resolveIosLayout(ROOT);
if (checks.has("ios-compile-only") && iosLayout.exists) {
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
      labelSuffix: " (Zero Simulator Boot)",
    })
  ) {
    ok = false;
  }
}

if (!ok) {
  process.exit(1);
}
