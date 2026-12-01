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

const NESTED_SCAN_ROOTS = ["packages", "apps"];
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

  for (const dockerfileRel of ["apps/server/Dockerfile"]) {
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
    globalDeps.includes("biome.json") && globalDeps.includes("packages/tooling/tsconfig.base.json"),
    'turbo.json globalDependencies must include "biome.json" and "packages/tooling/tsconfig.base.json"',
  );
});

// Architecture decisions (docs/adr) expressed as dependency bans. Each rule names the ADR
// that justifies it; changing a rule means changing the decision first.
const ARCHITECTURE_DEPENDENCY_RULES = [
  {
    adr: "docs/adr/0003-server-web-framework-hono.md",
    packages: ["apps/server/package.json", "apps/testbench/runner/package.json"],
    forbidden: ["fastify", "express", "koa", "@nestjs/core"],
  },
  {
    adr: "docs/adr/0004-client-stream-channel-sse.md",
    packages: ["apps/server/package.json"],
    forbidden: ["ws", "socket.io", "@hono/node-ws"],
  },
  {
    adr: "docs/adr/0005-web-ui-shadcn.md",
    packages: [
      "apps/admin-web/package.json",
      "apps/testbench/web/package.json",
      "packages/ui/package.json",
    ],
    forbidden: ["antd", "@ant-design/*", "@refinedev/*"],
  },
  {
    adr: "docs/adr/0006-async-queue-bullmq.md",
    packages: ["apps/server/package.json"],
    forbidden: ["bull", "bee-queue", "agenda"],
  },
];

const ZOD_MAJOR_ADR = "docs/adr/0013-zod-4.md";

function matchesForbidden(depName, pattern) {
  return pattern.endsWith("/*") ? depName.startsWith(pattern.slice(0, -1)) : depName === pattern;
}

/**
 * @param {Record<string, {dependencies?: Record<string,string>, devDependencies?: Record<string,string>}>} manifests
 *   keyed by repo-relative package.json path
 * @returns {string[]} human-readable violations
 */
function forbiddenDepsIn(pkgPath, pkg, rule) {
  const depNames = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
  return depNames
    .filter((depName) => rule.forbidden.some((pattern) => matchesForbidden(depName, pattern)))
    .map((depName) => `${pkgPath}: "${depName}" is forbidden by ${rule.adr}`);
}

function zodMajorViolationsIn(pkgPath, pkg) {
  return [pkg.dependencies?.zod, pkg.devDependencies?.zod]
    .filter((spec) => typeof spec === "string" && !/^[\^~]?4(\.|$)/.test(spec))
    .map((spec) => `${pkgPath}: zod "${spec}" must be major 4 (${ZOD_MAJOR_ADR})`);
}

function findArchitectureDependencyViolations(manifests) {
  const ruleViolations = ARCHITECTURE_DEPENDENCY_RULES.flatMap((rule) =>
    rule.packages
      .filter((pkgPath) => manifests[pkgPath] !== undefined)
      .flatMap((pkgPath) => forbiddenDepsIn(pkgPath, manifests[pkgPath], rule)),
  );
  const zodViolations = Object.entries(manifests).flatMap(([pkgPath, pkg]) =>
    zodMajorViolationsIn(pkgPath, pkg),
  );
  return [...ruleViolations, ...zodViolations];
}

test("architecture dependency rules point at existing ADRs and existing packages", () => {
  const missing = [];
  for (const rule of ARCHITECTURE_DEPENDENCY_RULES) {
    if (!fs.existsSync(path.join(ROOT, rule.adr))) {
      missing.push(`ADR ${rule.adr}`);
    }
    for (const pkgPath of rule.packages) {
      if (!fs.existsSync(path.join(ROOT, pkgPath))) {
        missing.push(`package ${pkgPath} (rule ${rule.adr})`);
      }
    }
  }
  if (!fs.existsSync(path.join(ROOT, ZOD_MAJOR_ADR))) {
    missing.push(`ADR ${ZOD_MAJOR_ADR}`);
  }
  assert.deepEqual(missing, [], `Stale architecture dependency rules:\n  ${missing.join("\n  ")}`);
});

test("architecture dependency check rejects forbidden packages and zod 3 (negative cases)", () => {
  const violations = findArchitectureDependencyViolations({
    "apps/server/package.json": {
      dependencies: { fastify: "^5.0.0", ws: "^8.0.0", bull: "^4.0.0", zod: "^3.25.0" },
    },
    "apps/admin-web/package.json": { dependencies: { "@refinedev/core": "^4.0.0" } },
    "packages/ui/package.json": { devDependencies: { antd: "^5.0.0" } },
  });
  assert.equal(violations.length, 6, violations.join("\n"));
  assert.deepEqual(
    findArchitectureDependencyViolations({
      "apps/server/package.json": {
        dependencies: { hono: "^4.13.0", bullmq: "^6.0.0", zod: "^4.6.7" },
      },
      "apps/admin-web/package.json": { dependencies: { "@tanstack/react-query": "^5.0.0" } },
    }),
    [],
  );
});

test("workspace dependencies follow architecture decisions (docs/adr)", () => {
  const manifests = {};
  for (const relPath of collectWorkspacePackageJsonPaths()) {
    manifests[relPath] = readJsonFile(relPath);
  }
  const violations = findArchitectureDependencyViolations(manifests);
  assert.deepEqual(
    violations,
    [],
    `Dependencies conflict with accepted architecture decisions (change the ADR first, see .agents/rules/architecture-decisions.md):\n  ${violations.join("\n  ")}`,
  );
});
