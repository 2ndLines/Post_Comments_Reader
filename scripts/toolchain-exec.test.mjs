import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  buildSwiftFormatArgs,
  buildSwiftLintArgs,
  buildXcodebuildArgs,
  buildXcodegenArgs,
  collectDirtyFiles,
  collectStagedFiles,
  DEFAULT_DUAL_IOS_SCHEMES,
  DEFAULT_SINGLE_IOS_SCHEME,
  denoiseXcodeLog,
  IOS_GENERIC_SIM_DESTINATION,
  parseCsvFileList,
  resolveAvailableSimulatorName,
  resolveIosLayout,
  resolveIosUnitSchemes,
  resolveSpmCacheDir,
  resolveWorktreeRoot,
  runStep,
} from "./lib/toolchain-exec.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function buildSanitizedGitEnv() {
  const env = { ...process.env };
  delete env.GIT_DIR;
  delete env.GIT_INDEX_FILE;
  delete env.GIT_WORK_TREE;
  delete env.GIT_COMMON_DIR;
  return env;
}

test("buildXcodegenArgs, buildSwiftLintArgs, buildSwiftFormatArgs, and buildXcodebuildArgs stay aligned", () => {
  assert.deepEqual(buildXcodegenArgs(), ["generate", "--use-cache", "--quiet"]);
  assert.deepEqual(buildSwiftLintArgs(), ["lint", "--strict", "--quiet"]);
  assert.deepEqual(buildSwiftFormatArgs("ios"), [
    "swift-format",
    "lint",
    "--strict",
    "--recursive",
    "ios/SharedKit",
    "ios/IngestKit",
    "ios/ShareExtension",
    "ios/App",
    "ios/Tests",
  ]);

  const spmDir = resolveSpmCacheDir({ PCR_SPM_CACHE_DIR: "/tmp/custom-spm-cache" });
  assert.equal(spmDir, "/tmp/custom-spm-cache");

  const buildArgs = buildXcodebuildArgs({
    action: "build-for-testing",
    scheme: "PostCommentsReaderCN",
    destination: IOS_GENERIC_SIM_DESTINATION,
    spmCacheDir: "/tmp/custom-spm-cache",
    extraArgs: ["-enableCodeCoverage", "YES"],
  });
  assert.deepEqual(buildArgs, [
    "build-for-testing",
    "-project",
    "PostCommentsReader.xcodeproj",
    "-scheme",
    "PostCommentsReaderCN",
    "-destination",
    "generic/platform=iOS Simulator",
    "-derivedDataPath",
    "DerivedData",
    "-clonedSourcePackagesDirPath",
    "/tmp/custom-spm-cache",
    "-skipPackagePluginValidation",
    "CODE_SIGNING_ALLOWED=NO",
    "-quiet",
    "-enableCodeCoverage",
    "YES",
  ]);
});

test("resolveIosUnitSchemes, resolveIosLayout, and resolveAvailableSimulatorName handle dual/single setups", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_toolchain_schemes_"));
  try {
    const dualYml = path.join(tmpDir, "dual.yml");
    fs.writeFileSync(
      dualYml,
      "schemes:\n  PostCommentsReaderCN:\n    build: {}\n  PostCommentsReaderIntl:\n    build: {}\n",
    );
    assert.deepEqual(resolveIosUnitSchemes(dualYml), DEFAULT_DUAL_IOS_SCHEMES);

    const singleYml = path.join(tmpDir, "single.yml");
    fs.writeFileSync(singleYml, "schemes:\n  PostCommentsReader:\n    build: {}\n");
    assert.deepEqual(resolveIosUnitSchemes(singleYml), DEFAULT_SINGLE_IOS_SCHEME);

    const layout = resolveIosLayout(ROOT);
    assert.equal(layout.exists, true);
    assert.equal(layout.iosRelPrefix, "ios");
    assert.equal(
      resolveAvailableSimulatorName("ios-audio", { IOS_SIM_NAME: "iPhone Custom Sim" }),
      "iPhone Custom Sim",
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("collectStagedFiles, collectDirtyFiles, parseCsvFileList, and resolveWorktreeRoot inspect Git state", () => {
  assert.deepEqual(parseCsvFileList(" a\\b.ts , , c/d.swift "), ["a/b.ts", "c/d.swift"]);

  const tmpRepo = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_toolchain_git_"));
  const env = buildSanitizedGitEnv();
  try {
    spawnSync("git", ["init", "-b", "main"], { cwd: tmpRepo, encoding: "utf8", env });
    spawnSync("git", ["config", "user.email", "test@example.com"], {
      cwd: tmpRepo,
      encoding: "utf8",
      env,
    });
    spawnSync("git", ["config", "user.name", "Test"], { cwd: tmpRepo, encoding: "utf8", env });

    const nestedDir = path.join(tmpRepo, "apps/server/src");
    fs.mkdirSync(nestedDir, { recursive: true });
    assert.equal(
      resolveWorktreeRoot(nestedDir, ROOT),
      fs.realpathSync(tmpRepo) === tmpRepo ? tmpRepo : path.resolve(tmpRepo),
    );

    fs.writeFileSync(path.join(tmpRepo, "apps/server/src/index.ts"), "export const v = 1;\n");
    spawnSync("git", ["add", "apps/server/src/index.ts"], { cwd: tmpRepo, encoding: "utf8", env });
    assert.deepEqual(collectStagedFiles(tmpRepo, { env }), ["apps/server/src/index.ts"]);

    spawnSync("git", ["commit", "-m", "init"], { cwd: tmpRepo, encoding: "utf8", env });
    assert.deepEqual(collectStagedFiles(tmpRepo, { env }), []);

    fs.mkdirSync(path.join(tmpRepo, "docs/prd"), { recursive: true });
    fs.writeFileSync(path.join(tmpRepo, "docs/prd/draft.md"), "ignored\n");
    fs.writeFileSync(path.join(tmpRepo, "apps/server/src/index.ts"), "export const v = 2;\n");

    const dirty = collectDirtyFiles(tmpRepo, {
      ignoredPrefixes: ["docs/prd/"],
      env,
    });
    assert.deepEqual(dirty, ["apps/server/src/index.ts"]);
  } finally {
    fs.rmSync(tmpRepo, { recursive: true, force: true });
  }
});

test("runStep, denoiseXcodeLog, and CLI entrypoint report timing, filter errors, and guard flags", () => {
  const events = [];
  const ok = runStep("Echo Pass", process.execPath, ["-e", "process.exit(0)"], {
    cwd: ROOT,
    onComplete: (ev) => events.push(ev),
  });
  assert.equal(ok, true);
  assert.equal(events.length, 1);
  assert.equal(events[0]?.status, 0);

  const failed = runStep(
    "Synthetic Failure",
    process.execPath,
    ["-e", "console.error('noise\\nApp.swift:12: error: type mismatch'); process.exit(2)"],
    {
      cwd: ROOT,
      formatFailure: denoiseXcodeLog,
      onComplete: (ev) => events.push(ev),
    },
  );
  assert.equal(failed, false);
  assert.equal(events[1]?.status, 2);
  assert.match(denoiseXcodeLog("line1\nFoo.swift:9: error: broken\nline3"), /error: broken/);

  const missingScheme = spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts/lib/toolchain-exec.mjs"), "ios-build"],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(missingScheme.status, 1);
  assert.match(missingScheme.stderr, /Missing --scheme/);

  const badSubcmd = spawnSync(
    process.execPath,
    [path.join(ROOT, "scripts/lib/toolchain-exec.mjs"), "unknown-cmd"],
    { cwd: ROOT, encoding: "utf8" },
  );
  assert.equal(badSubcmd.status, 1);
  assert.match(badSubcmd.stderr, /Unknown toolchain-exec subcommand/);
});

test("all four gate and binary-isolation consumers share toolchain-exec.mjs without duplicated iOS builders", () => {
  const nodeConsumers = [
    "scripts/precheck-compile.mjs",
    "scripts/run-worktree-fast-gate.mjs",
    "scripts/harness/run-gate.mjs",
  ];
  for (const rel of nodeConsumers) {
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    assert.match(src, /toolchain-exec\.mjs/, `${rel} must import toolchain-exec.mjs`);
    assert.doesNotMatch(
      src,
      /function\s+resolveIosUnitSchemes\b/,
      `${rel} must not duplicate resolveIosUnitSchemes`,
    );
    assert.doesNotMatch(
      src,
      /function\s+denoiseXcodeLog\b/,
      `${rel} must not duplicate denoiseXcodeLog`,
    );
    assert.doesNotMatch(
      src,
      /['"]-clonedSourcePackagesDirPath['"]/,
      `${rel} must delegate xcodebuild flags to buildXcodebuildArgs`,
    );
  }

  const binCheckSrc = fs.readFileSync(path.join(ROOT, "scripts/verify-ios-cn-binary.sh"), "utf8");
  assert.match(binCheckSrc, /scripts\/lib\/toolchain-exec\.mjs["']?\s+xcodegen/);
  assert.match(binCheckSrc, /scripts\/lib\/toolchain-exec\.mjs["']?\s+ios-build/);
  assert.doesNotMatch(binCheckSrc, /\bxcodegen\s+generate\b/);
  assert.doesNotMatch(binCheckSrc, /\bxcodebuild\s+build\b/);
});
