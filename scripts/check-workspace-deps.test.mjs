import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const REQUIRED_ROOT_AND_TOOLING_FILES = [
  "package.json",
  "pnpm-workspace.yaml",
  "pnpm-lock.yaml",
  "turbo.json",
  "biome.json",
  "packages/tooling/package.json",
  "packages/tooling/tsconfig.base.json",
  "packages/tooling/vitest.shared.ts",
];

const NESTED_SCAN_ROOTS = [
  "backend-bff",
  "admin-console",
  "tools/workbench/web",
  "packages",
  "apps",
];
const NESTED_FORBIDDEN_FILENAMES = new Set(["pnpm-lock.yaml", "pnpm-workspace.yaml"]);
const SKIP_DIRS = new Set(["node_modules", "dist", ".wrangler", ".turbo", ".venv", ".git"]);

const ALIGNED_DEPS = [
  "typescript",
  "zod",
  "@biomejs/biome",
  "vitest",
  "vite",
  "react",
  "react-dom",
];

function findFilesByName(relDir, targetNames, results = []) {
  const absDir = path.join(ROOT, relDir);
  if (!fs.existsSync(absDir)) {
    return results;
  }
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) {
      continue;
    }
    const childRel = path.join(relDir, entry.name);
    if (entry.isDirectory()) {
      findFilesByName(childRel, targetNames, results);
    } else if (targetNames.has(entry.name)) {
      results.push(childRel);
    }
  }
  return results;
}

function collectWorkspacePackageJsonPaths() {
  const found = [];
  const rootPkg = path.join(ROOT, "package.json");
  if (fs.existsSync(rootPkg)) {
    found.push("package.json");
  }
  const target = new Set(["package.json"]);
  for (const scanRoot of NESTED_SCAN_ROOTS) {
    findFilesByName(scanRoot, target, found);
  }
  return found.sort();
}

function readJsonFile(relPath) {
  const fullPath = path.join(ROOT, relPath);
  assert.ok(fs.existsSync(fullPath), `Expected JSON file to exist: ${relPath}`);
  return JSON.parse(fs.readFileSync(fullPath, "utf8"));
}

test("monorepo root configs and shared tooling files exist", () => {
  const missing = REQUIRED_ROOT_AND_TOOLING_FILES.filter(
    (relPath) => !fs.existsSync(path.join(ROOT, relPath)),
  );
  assert.deepEqual(missing, [], `Missing required monorepo files: ${missing.join(", ")}`);
});

test("zero nested pnpm-lock.yaml or pnpm-workspace.yaml exist inside subdirectories", () => {
  const offenders = [];
  for (const scanRoot of NESTED_SCAN_ROOTS) {
    findFilesByName(scanRoot, NESTED_FORBIDDEN_FILENAMES, offenders);
  }
  assert.deepEqual(
    offenders.sort(),
    [],
    `Found nested pnpm workspace/lockfile(s) outside repo root: ${offenders.join(", ")}`,
  );
});

test("all workspace packages use identical versions for shared toolchain dependencies", () => {
  const pkgPaths = collectWorkspacePackageJsonPaths();
  assert.ok(pkgPaths.length > 0, "Expected at least one workspace package.json");

  for (const depName of ALIGNED_DEPS) {
    const usages = [];
    for (const relPath of pkgPaths) {
      const pkg = readJsonFile(relPath);
      const depSpec = pkg.dependencies?.[depName];
      const devSpec = pkg.devDependencies?.[depName];
      if (typeof depSpec === "string") {
        usages.push(`${relPath} (dependencies): ${depSpec}`);
      }
      if (typeof devSpec === "string") {
        usages.push(`${relPath} (devDependencies): ${devSpec}`);
      }
    }

    assert.ok(usages.length > 0, `Expected at least one workspace package to declare "${depName}"`);

    const distinctVersions = new Set(
      usages.map((entry) => entry.slice(entry.lastIndexOf(": ") + 2)),
    );
    assert.equal(
      distinctVersions.size,
      1,
      `Version mismatch for "${depName}" across workspace packages:\n  ${usages.join("\n  ")}`,
    );
  }
});

test("root package.json pins packageManager and defines verify script covering lint, typecheck, and test", () => {
  const rootPkg = readJsonFile("package.json");
  assert.equal(rootPkg.private, true, "Root package.json must set private: true");
  assert.match(
    String(rootPkg.packageManager ?? ""),
    /^pnpm@\d+\.\d+\.\d+/,
    `Root package.json must pin packageManager to pnpm@x.y.z (got: ${String(rootPkg.packageManager)})`,
  );

  const scripts = rootPkg.scripts ?? {};
  assert.equal(typeof scripts.lint, "string", "Root package.json must define scripts.lint");
  assert.equal(
    typeof scripts.typecheck,
    "string",
    "Root package.json must define scripts.typecheck",
  );
  assert.equal(typeof scripts.test, "string", "Root package.json must define scripts.test");
  assert.equal(typeof scripts.verify, "string", "Root package.json must define scripts.verify");

  for (const stage of ["lint", "typecheck", "test"]) {
    assert.ok(
      scripts.verify.includes(stage),
      `Root scripts.verify must execute "${stage}" (got: ${scripts.verify})`,
    );
  }

  const turboConfig = readJsonFile("turbo.json");
  const tasks = turboConfig.tasks ?? {};
  for (const requiredTask of ["lint", "typecheck", "test", "build"]) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(tasks, requiredTask),
      `turbo.json tasks must define "${requiredTask}"`,
    );
  }
});

test("packages/tooling provides @pcr/tooling metadata and strict tsconfig.base.json", () => {
  const toolingPkg = readJsonFile("packages/tooling/package.json");
  assert.equal(toolingPkg.name, "@pcr/tooling");
  assert.equal(toolingPkg.private, true);

  const baseTsConfig = readJsonFile("packages/tooling/tsconfig.base.json");
  assert.equal(baseTsConfig.compilerOptions?.strict, true);
  assert.equal(baseTsConfig.compilerOptions?.noUncheckedIndexedAccess, true);
  assert.equal(baseTsConfig.compilerOptions?.exactOptionalPropertyTypes, true);
});

test("CI workflow, Dockerfiles, and turbo.json align with root packageManager and shared tooling", () => {
  const rootPkg = readJsonFile("package.json");
  const expectedPnpm = String(rootPkg.packageManager ?? "");
  assert.match(expectedPnpm, /^pnpm@\d+\.\d+\.\d+$/);

  const ciRaw = fs.readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
  const duplicatePnpmVersionPattern =
    /uses:\s*pnpm\/action-setup@[^\n]+\n\s+with:\s*\n\s+version:/m;
  assert.equal(
    duplicatePnpmVersionPattern.test(ciRaw),
    false,
    "CI workflow must not specify version under pnpm/action-setup when root packageManager is set",
  );
  assert.ok(
    ciRaw.includes("@pcr/tooling") || ciRaw.includes("pnpm verify"),
    "CI workflow must run @pcr/tooling lint/typecheck/test (directly or via pnpm verify)",
  );

  for (const dockerfileRel of ["backend-bff/Dockerfile", "tools/workbench/web/Dockerfile"]) {
    const dockerRaw = fs.readFileSync(path.join(ROOT, dockerfileRel), "utf8");
    assert.ok(
      dockerRaw.includes(`npm install -g ${expectedPnpm}`),
      `${dockerfileRel} must pin "npm install -g ${expectedPnpm}" matching root packageManager`,
    );
  }

  const turboConfig = readJsonFile("turbo.json");
  const globalDeps = Array.isArray(turboConfig.globalDependencies)
    ? turboConfig.globalDependencies
    : [];
  assert.ok(
    globalDeps.includes("admin-console/biome.json"),
    'turbo.json globalDependencies must include "admin-console/biome.json"',
  );
});
