import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const REQUIRED_ROOT_AND_TOOLING_FILES = [
  ".node-version",
  ".npmrc",
  "package.json",
  "pnpm-workspace.yaml",
  "pnpm-lock.yaml",
  "turbo.json",
  "biome.json",
  "vitest.config.ts",
  "packages/tooling/package.json",
  "packages/tooling/tsconfig.base.json",
  "packages/tooling/vitest.shared.ts",
];

const NESTED_SCAN_ROOTS = ["packages", "apps"];
const NESTED_FORBIDDEN_FILENAMES = new Set(["pnpm-lock.yaml", "pnpm-workspace.yaml"]);
const SKIP_DIRS = new Set(["node_modules", "dist", ".wrangler", ".turbo", ".venv", ".git"]);
const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies"];
const WORKSPACE_YAML_SECTION_RE = /^([A-Za-z][\w-]*):\s*(.*)$/;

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

function collectWorkspaceTsconfigPaths() {
  const found = [];
  for (const relDir of NESTED_SCAN_ROOTS) {
    collectMatchingTsconfigs(relDir, found);
  }
  return found.sort();
}

function collectMatchingTsconfigs(relDir, results) {
  const absDir = path.join(ROOT, relDir);
  if (!fs.existsSync(absDir)) {
    return;
  }
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) {
      continue;
    }
    const childRel = path.join(relDir, entry.name);
    if (entry.isDirectory()) {
      collectMatchingTsconfigs(childRel, results);
    } else if (/^tsconfig(?:\.[a-z]+)?\.json$/.test(entry.name)) {
      results.push(childRel);
    }
  }
}

function readJsonFile(relPath) {
  const fullPath = path.join(ROOT, relPath);
  assert.ok(fs.existsSync(fullPath), `Expected JSON file to exist: ${relPath}`);
  return JSON.parse(fs.readFileSync(fullPath, "utf8"));
}

function unquoteYamlScalar(raw) {
  return raw.replace(/^['"]|['"]$/g, "");
}

function parseCatalogEntry(rawLine, catalog) {
  const kvMatch = rawLine.match(/^ {2}([^:#]+):\s*([^\s#]+)\s*$/);
  if (!kvMatch) return;
  const key = unquoteYamlScalar((kvMatch[1] ?? "").trim());
  const val = unquoteYamlScalar((kvMatch[2] ?? "").trim());
  if (key && val) catalog[key] = val;
}

function parsePackageGlobEntry(rawLine, packages) {
  const listMatch = rawLine.match(/^ {2}-\s*([^\s#]+)\s*$/);
  if (!listMatch) return;
  const pkgGlob = unquoteYamlScalar(listMatch[1] ?? "");
  if (pkgGlob) packages.push(pkgGlob);
}

function parseWorkspaceYamlLine(rawLine, state) {
  const trimmed = rawLine.trim();
  if (!trimmed || trimmed.startsWith("#")) return;
  const sectionMatch = rawLine.match(WORKSPACE_YAML_SECTION_RE);
  if (sectionMatch) {
    state.section = sectionMatch[1] ?? "";
    if (state.section === "catalogPrune") {
      state.catalogPrune = (sectionMatch[2] ?? "").trim();
    }
    return;
  }
  if (state.section === "packages") {
    parsePackageGlobEntry(rawLine, state.packages);
  } else if (state.section === "catalog") {
    parseCatalogEntry(rawLine, state.catalog);
  }
}

function parsePnpmWorkspaceConfig(rawYaml) {
  const state = { section: "", packages: [], catalog: {}, catalogPrune: "" };
  for (const rawLine of rawYaml.split(/\r?\n/)) {
    parseWorkspaceYamlLine(rawLine, state);
  }
  return {
    packages: state.packages,
    catalog: state.catalog,
    catalogPrune: state.catalogPrune,
  };
}

function readWorkspaceCatalog() {
  const rawYaml = fs.readFileSync(path.join(ROOT, "pnpm-workspace.yaml"), "utf8");
  return parsePnpmWorkspaceConfig(rawYaml);
}

function resolveCatalogSpec(spec, catalog, depName) {
  if (spec !== "catalog:") {
    return spec;
  }
  return catalog[depName] ?? spec;
}

function collectManifestExternalDeps(pkg) {
  const entries = [];
  for (const field of DEP_FIELDS) {
    const record = pkg[field] ?? {};
    for (const [depName, spec] of Object.entries(record)) {
      if (typeof spec === "string" && !spec.startsWith("workspace:")) {
        entries.push({ field, depName, spec });
      }
    }
  }
  return entries;
}

function checkSinglePackageCatalogUsage(pkgPath, pkg, catalog, usedCatalogKeys, packageCounts) {
  const seenInPackage = new Set();
  const violations = [];
  for (const { field, depName, spec } of collectManifestExternalDeps(pkg)) {
    seenInPackage.add(depName);
    const inCatalog = Object.hasOwn(catalog, depName);
    if (inCatalog) {
      usedCatalogKeys.add(depName);
      if (spec !== "catalog:") {
        violations.push(`${pkgPath} (${field}): "${depName}" must use "catalog:" (got "${spec}")`);
      }
    } else if (spec === "catalog:") {
      violations.push(
        `${pkgPath} (${field}): "${depName}" uses "catalog:" but is missing from pnpm-workspace.yaml`,
      );
    }
  }
  for (const depName of seenInPackage) {
    packageCounts.set(depName, (packageCounts.get(depName) ?? 0) + 1);
  }
  return violations;
}

function findCatalogViolations(manifests, catalog) {
  const usedCatalogKeys = new Set();
  const packageCounts = new Map();
  const usageViolations = Object.entries(manifests).flatMap(([pkgPath, pkg]) =>
    checkSinglePackageCatalogUsage(pkgPath, pkg, catalog, usedCatalogKeys, packageCounts),
  );
  const uncatalogedShared = [...packageCounts.entries()]
    .filter(([depName, count]) => count >= 2 && !Object.hasOwn(catalog, depName))
    .map(
      ([depName, count]) =>
        `"${depName}" is shared across ${count} packages and must be in pnpm-workspace.yaml catalog`,
    );
  const unusedCatalog = Object.keys(catalog)
    .filter((depName) => !usedCatalogKeys.has(depName))
    .map(
      (depName) =>
        `pnpm-workspace.yaml catalog entry "${depName}" is unused across workspace manifests`,
    );
  return [...usageViolations, ...uncatalogedShared, ...unusedCatalog];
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

test("pnpm-workspace.yaml defines catalog, excludes prototype, and avoids catalogPrune lockfile regression", () => {
  const wsConfig = readWorkspaceCatalog();
  assert.ok(
    wsConfig.packages.includes("!prototype/**"),
    'pnpm-workspace.yaml packages must exclude "!prototype/**"',
  );
  assert.notEqual(
    wsConfig.catalogPrune,
    "true",
    "pnpm-workspace.yaml must not enable catalogPrune: true (breaks turbo prune --frozen-lockfile)",
  );
  assert.ok(
    Object.keys(wsConfig.catalog).length >= 20,
    "pnpm-workspace.yaml catalog must centralize shared workspace dependencies",
  );
  assert.match(
    String(wsConfig.catalog.vitest ?? ""),
    /^\d+\.\d+\.\d+$/,
    "pnpm-workspace.yaml catalog.vitest must pin exact version x.y.z",
  );
  assert.equal(
    wsConfig.catalog.vitest,
    wsConfig.catalog["@vitest/coverage-v8"],
    "pnpm-workspace.yaml must lock vitest and @vitest/coverage-v8 to the exact same version",
  );

  const manifests = {};
  for (const relPath of collectWorkspacePackageJsonPaths()) {
    manifests[relPath] = readJsonFile(relPath);
  }
  const violations = findCatalogViolations(manifests, wsConfig.catalog);
  assert.deepEqual(
    violations,
    [],
    `pnpm catalog governance violations:\n  ${violations.join("\n  ")}`,
  );
});

test("pnpm catalog check rejects hardcoded overrides, uncataloged shared deps, and orphan entries (negative cases)", () => {
  const sampleCatalog = {
    typescript: "^5.8.3",
    zod: "^4.6.7",
    unusedPkg: "^1.0.0",
  };
  const violations = findCatalogViolations(
    {
      "packages/a/package.json": {
        dependencies: { zod: "^4.6.7", hono: "^4.7.10", missingCat: "catalog:" },
        devDependencies: { typescript: "catalog:" },
      },
      "packages/b/package.json": {
        dependencies: { zod: "catalog:", hono: "^4.7.10" },
      },
    },
    sampleCatalog,
  );
  assert.equal(violations.length, 4, violations.join("\n"));
});

test("root package.json pins packageManager and defines verify script covering lint, typecheck, test, and build", () => {
  const rootPkg = readJsonFile("package.json");
  assert.equal(rootPkg.private, true, "Root package.json must set private: true");
  assert.match(
    String(rootPkg.packageManager ?? ""),
    /^pnpm@\d+\.\d+\.\d+$/,
    `Root package.json must pin packageManager to pnpm@x.y.z (got: ${String(rootPkg.packageManager)})`,
  );

  const scripts = rootPkg.scripts ?? {};
  for (const scriptName of [
    "lint",
    "lint:affected",
    "lint:scripts",
    "lint:staged",
    "typecheck",
    "typecheck:affected",
    "test",
    "test:affected",
    "test:projects",
    "test:watch",
    "build",
    "build:affected",
    "affected:query",
    "contracts:gen",
    "contracts:watch",
    "contracts:check",
    "task",
    "unattended",
    "verify",
    "verify:affected",
  ]) {
    assert.equal(
      typeof scripts[scriptName],
      "string",
      `Root package.json must define scripts.${scriptName}`,
    );
  }
  for (const stage of ["lint", "typecheck", "test", "build"]) {
    assert.ok(
      scripts.verify.includes(stage),
      `Root scripts.verify must execute "${stage}" (got: ${scripts.verify})`,
    );
  }

  const turboConfig = readJsonFile("turbo.json");
  const tasks = turboConfig.tasks ?? {};
  for (const requiredTask of [
    "transit",
    "//#contracts:check",
    "//#lint:scripts",
    "lint",
    "typecheck",
    "test",
    "test:int",
    "build",
    "dev",
  ]) {
    assert.ok(Object.hasOwn(tasks, requiredTask), `turbo.json tasks must define "${requiredTask}"`);
  }
  assert.deepEqual(
    tasks.lint?.dependsOn ?? [],
    [],
    "turbo.json tasks.lint.dependsOn must be [] so single-package lint cache is not invalidated by upstream changes",
  );
  assert.equal(
    tasks["test:int"]?.cache,
    false,
    "turbo.json tasks['test:int'] must disable caching for external container/DB tests",
  );
  assert.ok(
    Array.isArray(tasks.dev?.passThroughEnv) && tasks.dev.passThroughEnv.includes("PCR_*"),
    "turbo.json tasks.dev.passThroughEnv must forward local PCR_* variables in strict mode",
  );
});

test("Makefile converges onto single-screen core targets and unified task CLI", () => {
  const makefileRaw = fs.readFileSync(path.join(ROOT, "Makefile"), "utf8");
  assert.match(makefileRaw, /^task:\n/m, "Makefile must define unified task target");
  assert.equal(
    /^(?:task-(?:list|show|create|update|delete|merged|requeue|validate)|lint-(?:packages|server|admin|testbench)|test-(?:packages|server|admin|testbench)):/m.test(
      makefileRaw,
    ),
    false,
    "Makefile must not reintroduce per-subcommand task-* or manual per-package lint-*/test-* passthrough targets",
  );
});

test("packages/tooling provides strict tsconfig.base.json and all workspace tsconfigs extend it", () => {
  const toolingPkg = readJsonFile("packages/tooling/package.json");
  assert.equal(toolingPkg.name, "@pcr/tooling");
  assert.equal(toolingPkg.private, true);

  const baseTsConfig = readJsonFile("packages/tooling/tsconfig.base.json");
  const opts = baseTsConfig.compilerOptions ?? {};
  assert.equal(opts.strict, true);
  assert.equal(opts.noUncheckedIndexedAccess, true);
  assert.equal(opts.exactOptionalPropertyTypes, true);
  assert.equal(opts.verbatimModuleSyntax, true);
  assert.equal(opts.erasableSyntaxOnly, true);
  assert.equal(opts.moduleDetection, "force");
  assert.equal(opts.incremental, true);
  const expectedBuildInfo = ["$", "{configDir}/node_modules/.tmp/tsconfig.tsbuildinfo"].join("");
  assert.equal(opts.tsBuildInfoFile, expectedBuildInfo);
  assert.equal(opts.composite, undefined);

  const unalignedTsconfigs = collectWorkspaceTsconfigPaths().filter((relPath) => {
    if (relPath === "packages/tooling/tsconfig.base.json") return false;
    const cfg = readJsonFile(relPath);
    if (Array.isArray(cfg.references) && Array.isArray(cfg.files) && cfg.files.length === 0) {
      return false;
    }
    const expectedExtends =
      relPath === "packages/tooling/tsconfig.json"
        ? "./tsconfig.base.json"
        : "@pcr/tooling/tsconfig.base.json";
    return cfg.extends !== expectedExtends;
  });
  assert.deepEqual(
    unalignedTsconfigs,
    [],
    `Workspace tsconfig files must extend @pcr/tooling/tsconfig.base.json: ${unalignedTsconfigs.join(", ")}`,
  );
  const rootVitestRaw = fs.readFileSync(path.join(ROOT, "vitest.config.ts"), "utf8");
  assert.ok(
    rootVitestRaw.includes("createRootVitestProjectsConfig"),
    "Root vitest.config.ts must delegate to createRootVitestProjectsConfig from vitest.shared.ts",
  );
  const vitestConfigs = [];
  for (const scanRoot of NESTED_SCAN_ROOTS) {
    findFilesByName(scanRoot, new Set(["vitest.config.ts"]), vitestConfigs);
  }
  const unsharedVitestConfigs = vitestConfigs.filter(
    (relPath) => !fs.readFileSync(path.join(ROOT, relPath), "utf8").includes("vitest.shared"),
  );
  assert.deepEqual(
    unsharedVitestConfigs,
    [],
    `Workspace vitest.config.ts files must build upon @pcr/tooling/vitest.shared: ${unsharedVitestConfigs.join(", ")}`,
  );
});

test(".npmrc, .node-version, workflows, and Dockerfile stay strictly aligned", () => {
  const rootPkg = readJsonFile("package.json");
  const { catalog } = readWorkspaceCatalog();
  const expectedPnpm = String(rootPkg.packageManager ?? "");
  assert.match(expectedPnpm, /^pnpm@\d+\.\d+\.\d+$/);
  const expectedTurboVersion = String(catalog.turbo ?? "").replace(/^[\^~]/, "");
  assert.match(expectedTurboVersion, /^\d+\.\d+\.\d+$/);

  const npmrcRaw = fs.readFileSync(path.join(ROOT, ".npmrc"), "utf8");
  assert.match(npmrcRaw, /^engine-strict=true$/m, ".npmrc must enforce engine-strict=true");
  assert.match(
    npmrcRaw,
    /^strict-peer-dependencies=true$/m,
    ".npmrc must enforce strict-peer-dependencies=true",
  );

  const nodeMajor = fs.readFileSync(path.join(ROOT, ".node-version"), "utf8").trim();
  assert.match(nodeMajor, /^\d+$/, `.node-version must specify major version (got "${nodeMajor}")`);
  const nextMajor = Number(nodeMajor) + 1;
  const enginesNode = String(rootPkg.engines?.node ?? "");
  assert.ok(
    enginesNode.startsWith(`>=${nodeMajor}.`) && enginesNode.includes(`<${nextMajor}`),
    `package.json engines.node (${enginesNode}) must bound >=${nodeMajor}.x <${nextMajor} matching .node-version`,
  );
  const typesNodeSpec = String(catalog["@types/node"] ?? "");
  assert.match(
    typesNodeSpec,
    new RegExp(`^[\\^~]?${nodeMajor}\\.`),
    `pnpm-workspace.yaml catalog["@types/node"] (${typesNodeSpec}) must match .node-version (${nodeMajor})`,
  );

  for (const wfRel of [".github/workflows/ci.yml", ".github/workflows/release.yml"]) {
    const wfRaw = fs.readFileSync(path.join(ROOT, wfRel), "utf8");
    const duplicatePnpmVersionPattern =
      /uses:\s*pnpm\/action-setup@[^\n]+\n\s+with:\s*\n\s+version:/m;
    assert.equal(
      duplicatePnpmVersionPattern.test(wfRaw),
      false,
      `${wfRel} must not specify version under pnpm/action-setup when root packageManager is set`,
    );
    assert.equal(
      /\bnode-version:\s*/.test(wfRaw),
      false,
      `${wfRel} must use node-version-file: '.node-version' instead of hardcoded node-version`,
    );
    assert.match(
      wfRaw,
      /node-version-file:\s*['"]?\.node-version['"]?/,
      `${wfRel} must reference .node-version via node-version-file`,
    );
  }
  const ciRaw = fs.readFileSync(path.join(ROOT, ".github/workflows/ci.yml"), "utf8");
  assert.ok(ciRaw.includes("pnpm verify"), "CI workflow must run pnpm verify");

  const dockerRaw = fs.readFileSync(path.join(ROOT, "apps/server/Dockerfile"), "utf8");
  assert.ok(
    dockerRaw.includes(`FROM node:${nodeMajor}-slim`),
    `apps/server/Dockerfile must use node:${nodeMajor}-slim matching .node-version`,
  );
  assert.ok(
    dockerRaw.includes(`npm install -g ${expectedPnpm} turbo@${expectedTurboVersion}`),
    `apps/server/Dockerfile must pin "${expectedPnpm} turbo@${expectedTurboVersion}" in build stage`,
  );
  assert.ok(
    dockerRaw.includes("turbo prune") && dockerRaw.includes("--docker"),
    "apps/server/Dockerfile must use turbo prune --docker",
  );
  const runtimeStage = dockerRaw.slice(dockerRaw.lastIndexOf("\nFROM "));
  assert.equal(
    /\bpnpm\b|\bnpm install\b/.test(runtimeStage),
    false,
    "apps/server/Dockerfile runtime stage must not install or retain pnpm/npm",
  );
});

test("turbo.json and biome.json enforce caching, boundaries, VCS, CSS, and Node 26 flag rules", () => {
  const turboConfig = readJsonFile("turbo.json");
  assert.ok(Boolean(turboConfig.cacheMaxAge), "turbo.json must configure cacheMaxAge");
  assert.ok(Boolean(turboConfig.cacheMaxSize), "turbo.json must configure cacheMaxSize");
  assert.equal(
    turboConfig.futureFlags?.affectedUsingTaskInputs,
    true,
    "turbo.json must enable futureFlags.affectedUsingTaskInputs",
  );
  assert.equal(
    turboConfig.futureFlags?.filterUsingTasks,
    true,
    "turbo.json must enable futureFlags.filterUsingTasks",
  );
  assert.equal(
    turboConfig.futureFlags?.githubActionsRemoteBaseRefFallback,
    true,
    "turbo.json must enable futureFlags.githubActionsRemoteBaseRefFallback",
  );
  assert.ok(
    Object.keys(turboConfig.boundaries?.tags ?? {}).length >= 4,
    "turbo.json must define architectural boundaries.tags rules",
  );
  const globalDeps = turboConfig.globalDependencies ?? [];
  for (const requiredGlobal of ["biome.json", "packages/tooling/tsconfig.base.json"]) {
    assert.ok(
      globalDeps.includes(requiredGlobal),
      `turbo.json globalDependencies must include "${requiredGlobal}"`,
    );
  }
  assert.equal(
    globalDeps.includes("pnpm-workspace.yaml"),
    false,
    "turbo.json globalDependencies must not include pnpm-workspace.yaml (avoids global cache busting)",
  );
  assert.equal(
    (turboConfig.tasks?.build?.inputs ?? []).includes(".env*"),
    false,
    "turbo.json tasks.build.inputs must not include wildcard .env* (declare explicit env keys instead)",
  );

  for (const pkgJsonRel of collectWorkspacePackageJsonPaths().filter((p) => p !== "package.json")) {
    const pkgManifest = readJsonFile(pkgJsonRel);
    assert.equal(
      String(pkgManifest.scripts?.lint ?? "").includes("--config-path"),
      false,
      `${pkgJsonRel} scripts.lint must rely on root biome.json auto-discovery instead of --config-path`,
    );
    const pkgTurboRel = path.join(path.dirname(pkgJsonRel), "turbo.json");
    const pkgTurbo = readJsonFile(pkgTurboRel);
    assert.equal(pkgTurbo.extends?.[0], "//", `${pkgTurboRel} must extend ["//"]`);
    assert.ok((pkgTurbo.tags?.length ?? 0) > 0, `${pkgTurboRel} must declare non-empty tags`);
  }

  const biomeConfig = readJsonFile("biome.json");
  assert.equal(biomeConfig.vcs?.enabled, true, "biome.json must enable vcs integration");
  assert.equal(biomeConfig.vcs?.useIgnoreFile, true, "biome.json must enable vcs.useIgnoreFile");
  assert.equal(
    biomeConfig.css?.parser?.tailwindDirectives,
    true,
    "biome.json must enable css.parser.tailwindDirectives for Tailwind CSS v4",
  );
  assert.equal(
    (biomeConfig.files?.includes ?? []).some((glob) => String(glob).includes(".css")),
    false,
    "biome.json files.includes must not globally exclude *.css files",
  );

  const removedNode26Flag = ["--experimental", "transform-types"].join("-");
  const flagScanFiles = [
    "Makefile",
    "docker-compose.yml",
    "apps/server/Dockerfile",
    ".githooks/pre-commit",
    ".github/workflows/ci.yml",
    ".github/workflows/release.yml",
    "eval/run_eval.mjs",
    "scripts/verify-test-guardrails.mjs",
    "scripts/verify-module-inventory.mjs",
    "scripts/harness/run-gate.mjs",
    "scripts/harness/verify-anti-false-green.mjs",
    "scripts/harness/verify-red.mjs",
    ...collectWorkspacePackageJsonPaths(),
  ];
  const staleFlagFiles = flagScanFiles.filter((rel) =>
    fs.readFileSync(path.join(ROOT, rel), "utf8").includes(removedNode26Flag),
  );
  assert.deepEqual(
    staleFlagFiles,
    [],
    `Node 26 removed ${removedNode26Flag}; delete it from: ${staleFlagFiles.join(", ")}`,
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
    adr: "docs/adr/0014-web-ui-antd.md",
    packages: [
      "apps/admin-web/package.json",
      "apps/testbench/web/package.json",
      "packages/ui/package.json",
    ],
    forbidden: ["@refinedev/*", "react-hook-form", "@ant-design/v5-patch-for-react-19"],
  },
  {
    adr: "docs/adr/0006-async-queue-bullmq.md",
    packages: ["apps/server/package.json"],
    forbidden: ["bull", "bee-queue", "agenda"],
  },
];

const ZOD_MAJOR_ADR = "docs/adr/0013-zod-4.md";
const ANTD_MAJOR_ADR = "docs/adr/0014-web-ui-antd.md";
const ANTD_MAJOR_PACKAGES = new Set([
  "apps/admin-web/package.json",
  "apps/testbench/web/package.json",
  "packages/ui/package.json",
]);

function matchesForbidden(depName, pattern) {
  return pattern.endsWith("/*") ? depName.startsWith(pattern.slice(0, -1)) : depName === pattern;
}

/**
 * @param {Record<string, {dependencies?: Record<string,string>, devDependencies?: Record<string,string>, peerDependencies?: Record<string,string>}>} manifests
 *   keyed by repo-relative package.json path
 * @param {Record<string, string>} [catalog]
 * @returns {string[]} human-readable violations
 */
function forbiddenDepsIn(pkgPath, pkg, rule) {
  const depNames = Object.keys({
    ...pkg.dependencies,
    ...pkg.devDependencies,
    ...pkg.peerDependencies,
  });
  return depNames
    .filter((depName) => rule.forbidden.some((pattern) => matchesForbidden(depName, pattern)))
    .map((depName) => `${pkgPath}: "${depName}" is forbidden by ${rule.adr}`);
}

function zodMajorViolationsIn(pkgPath, pkg, catalog = {}) {
  return [pkg.dependencies?.zod, pkg.devDependencies?.zod]
    .filter((spec) => typeof spec === "string")
    .map((spec) => resolveCatalogSpec(spec, catalog, "zod"))
    .filter((resolved) => !/^[\^~]?4(\.|$)/.test(resolved))
    .map((resolved) => `${pkgPath}: zod "${resolved}" must be major 4 (${ZOD_MAJOR_ADR})`);
}

function antdPeerOnlyViolationsIn(pkgPath, pkg) {
  if (pkgPath !== "packages/ui/package.json") {
    return [];
  }
  return ["antd", "@ant-design/cssinjs", "@ant-design/icons"]
    .filter((depName) => typeof pkg.dependencies?.[depName] === "string")
    .map(
      (depName) =>
        `${pkgPath}: "${depName}" must be in peerDependencies/devDependencies, not dependencies (${ANTD_MAJOR_ADR})`,
    );
}

function antdMajorViolationsIn(pkgPath, pkg, catalog = {}) {
  if (!ANTD_MAJOR_PACKAGES.has(pkgPath)) {
    return [];
  }
  const majorViolations = ["antd", "@ant-design/icons"].flatMap((depName) =>
    [pkg.dependencies?.[depName], pkg.devDependencies?.[depName], pkg.peerDependencies?.[depName]]
      .filter((spec) => typeof spec === "string")
      .map((spec) => resolveCatalogSpec(spec, catalog, depName))
      .filter((resolved) => !/^[\^~]?6(\.|$)/.test(resolved))
      .map(
        (resolved) => `${pkgPath}: ${depName} "${resolved}" must be major 6 (${ANTD_MAJOR_ADR})`,
      ),
  );
  return [...majorViolations, ...antdPeerOnlyViolationsIn(pkgPath, pkg)];
}

function findArchitectureDependencyViolations(manifests, catalog = {}) {
  const ruleViolations = ARCHITECTURE_DEPENDENCY_RULES.flatMap((rule) =>
    rule.packages
      .filter((pkgPath) => manifests[pkgPath] !== undefined)
      .flatMap((pkgPath) => forbiddenDepsIn(pkgPath, manifests[pkgPath], rule)),
  );
  const zodViolations = Object.entries(manifests).flatMap(([pkgPath, pkg]) =>
    zodMajorViolationsIn(pkgPath, pkg, catalog),
  );
  const antdViolations = Object.entries(manifests).flatMap(([pkgPath, pkg]) =>
    antdMajorViolationsIn(pkgPath, pkg, catalog),
  );
  return [...ruleViolations, ...zodViolations, ...antdViolations];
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
  if (!fs.existsSync(path.join(ROOT, ANTD_MAJOR_ADR))) {
    missing.push(`ADR ${ANTD_MAJOR_ADR}`);
  }
  assert.deepEqual(missing, [], `Stale architecture dependency rules:\n  ${missing.join("\n  ")}`);
});

test("architecture dependency check rejects forbidden packages, zod 3, and antd 5 including via catalog: (negative cases)", () => {
  const violations = findArchitectureDependencyViolations(
    {
      "apps/server/package.json": {
        dependencies: { fastify: "^5.0.0", ws: "^8.0.0", bull: "^4.0.0", zod: "catalog:" },
      },
      "apps/admin-web/package.json": {
        dependencies: {
          "@refinedev/core": "^4.0.0",
          "react-hook-form": "^7.54.0",
          "@ant-design/v5-patch-for-react-19": "^1.0.3",
        },
      },
      "packages/ui/package.json": {
        dependencies: { antd: "catalog:" },
        devDependencies: { "@ant-design/icons": "catalog:" },
      },
    },
    {
      zod: "^3.25.0",
      antd: "^6.7.2",
      "@ant-design/icons": "^5.6.0",
    },
  );
  assert.equal(violations.length, 9, violations.join("\n"));
  assert.deepEqual(
    findArchitectureDependencyViolations(
      {
        "apps/server/package.json": {
          dependencies: { hono: "catalog:", bullmq: "^6.0.0", zod: "catalog:" },
        },
        "packages/ui/package.json": {
          peerDependencies: { antd: "catalog:", "@ant-design/icons": "catalog:" },
        },
        "apps/admin-web/package.json": {
          dependencies: {
            antd: "catalog:",
            "@ant-design/icons": "catalog:",
            "@tanstack/react-query": "^5.0.0",
          },
        },
      },
      {
        hono: "^4.7.10",
        zod: "^4.6.7",
        antd: "^6.7.2",
        "@ant-design/icons": "^6.3.4",
      },
    ),
    [],
  );
});

test("workspace dependencies follow architecture decisions (docs/adr)", () => {
  const { catalog } = readWorkspaceCatalog();
  const manifests = {};
  for (const relPath of collectWorkspacePackageJsonPaths()) {
    manifests[relPath] = readJsonFile(relPath);
  }
  const violations = findArchitectureDependencyViolations(manifests, catalog);
  assert.deepEqual(
    violations,
    [],
    `Dependencies conflict with accepted architecture decisions (change the ADR first, see .agents/rules/architecture-decisions.md):\n  ${violations.join("\n  ")}`,
  );
});

// ADR 0011 (D-I): production iOS code runs the generated client on the official URLSessionTransport
// and adds no hand-written request/response structs. Test targets (ios/Tests) may define doubles.
const IOS_ADR = "docs/adr/0011-ios-network-swift-openapi-generator.md";
const IOS_PRODUCTION_ROOTS = [
  "ios/App",
  "ios/ConvergedAPI",
  "ios/SharedKit",
  "ios/IngestKit",
  "ios/ShareExtension",
];
// Hand-written wire types that predate the generated client. The list may only shrink: a new
// `*Wire` type fails, and a removed one must be deleted here.
const IOS_LEGACY_WIRE_TYPES = [
  "BffErrorWire",
  "CanonicalUnitWire",
  "ClientConfigBundleWire",
  "DirectorPrefsWire",
  "JwsHeaderWire",
  "OrchestrateRequestWire",
  "RawUtteranceWire",
  "ResumeCursorWire",
  "VideoChapterWire",
];
const CLIENT_TRANSPORT_CONFORMANCE =
  /^\s*(?:(?:public|internal|private|fileprivate|package|final|nonisolated)\s+)*(?:struct|class|actor|enum|extension)\s+[\w.]+(?:<[^>{]*>)?\s*:[^{=]*\b(?:ClientTransport|ConvergedClientTransport)\b/m;
const WIRE_TYPE_DECLARATION = /\b(?:struct|class|enum|actor)\s+([A-Za-z]\w*Wire)\b/g;

function collectSwiftSources(relDir, results = []) {
  const absDir = path.join(ROOT, relDir);
  if (!fs.existsSync(absDir)) return results;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const relPath = path.join(relDir, entry.name);
    if (entry.isDirectory()) {
      collectSwiftSources(relPath, results);
    } else if (entry.name.endsWith(".swift")) {
      results.push(relPath);
    }
  }
  return results;
}

function findIosNetworkViolations(sources) {
  const transports = sources
    .filter((source) => CLIENT_TRANSPORT_CONFORMANCE.test(source.text))
    .map((source) => `${source.path}: ClientTransport implementation`);
  const wireNames = new Set(
    sources.flatMap((source) =>
      Array.from(source.text.matchAll(WIRE_TYPE_DECLARATION), (m) => m[1]),
    ),
  );
  const newWires = [...wireNames]
    .filter((name) => !IOS_LEGACY_WIRE_TYPES.includes(name))
    .map((name) => `${name}: new hand-written *Wire type`);
  const staleAllowlist = IOS_LEGACY_WIRE_TYPES.filter((name) => !wireNames.has(name)).map(
    (name) => `${name}: removed; delete it from IOS_LEGACY_WIRE_TYPES`,
  );
  return [...transports, ...newWires, ...staleAllowlist];
}

test("iOS network check rejects ClientTransport implementations and new *Wire types (negative cases)", () => {
  const legacy = IOS_LEGACY_WIRE_TYPES.map((name) => ({
    path: `legacy/${name}.swift`,
    text: `struct ${name}: Decodable {}`,
  }));
  const offending = [
    { path: "a.swift", text: "struct StubTransport: ClientTransport {\n}" },
    { path: "b.swift", text: "  public final class X: NSObject, ConvergedClientTransport {}" },
    { path: "c.swift", text: "extension Foo: Sendable, ClientTransport {}" },
    { path: "d.swift", text: "struct AccountMeWire: Codable {}" },
  ];
  const allowed = [
    { path: "e.swift", text: "public typealias ConvergedClientTransport = ClientTransport" },
    { path: "f.swift", text: "func make() -> any ConvergedClientTransport { t }" },
  ];
  assert.equal(findIosNetworkViolations([...legacy, ...allowed]).length, 0);
  assert.equal(findIosNetworkViolations([...legacy, ...allowed, ...offending]).length, 4);
  assert.equal(findIosNetworkViolations(legacy.slice(1)).length, 1);
});

test("production iOS code follows ADR 0011 (no ClientTransport implementations, no new *Wire)", () => {
  assert.ok(fs.existsSync(path.join(ROOT, IOS_ADR)), `${IOS_ADR} is missing`);
  const sources = IOS_PRODUCTION_ROOTS.flatMap((root) => collectSwiftSources(root)).map(
    (relPath) => ({
      path: relPath,
      text: fs.readFileSync(path.join(ROOT, relPath), "utf8"),
    }),
  );
  assert.ok(sources.length > 0, "no Swift sources found under the iOS production roots");
  assert.deepEqual(findIosNetworkViolations(sources), [], `violates ${IOS_ADR}`);
});

// ADR 0011 (D-I): service tests inject APIProtocol doubles (StubConvergedClients); driving the
// generated client over the fetch-level transport is reserved for middleware, transport and
// client-plus-mapping (shared fixture) tests, listed here.
const IOS_TRANSPORT_LEVEL_TEST_FILES = [
  "ios/Tests/TestSupport/FetchDataClientTransport.swift",
  "ios/Tests/FeaturesTests/ConvergedAPITestSupport.swift",
  "ios/Tests/FeaturesTests/ConvergedAPIDeclaredErrorComponentTests.swift",
  "ios/Tests/FeaturesTests/ConvergedAPISignedRequestComponentTests.swift",
  "ios/Tests/FeaturesTests/ConvergedAPIFixtureComponentTests.swift",
];
const TRANSPORT_LEVEL_CLIENT =
  /\b(?:FetchDataClientTransport|GeneratedConvergedClientProvider)\b|\bharness\.clients\b/;

function findTransportLevelTestViolations(sources) {
  return sources
    .filter((source) => TRANSPORT_LEVEL_CLIENT.test(source.text))
    .filter((source) => !IOS_TRANSPORT_LEVEL_TEST_FILES.includes(source.path))
    .map((source) => `${source.path}: service test drives the generated client over a transport`);
}

test("iOS transport-level test check flags unlisted files (negative cases)", () => {
  const sources = [
    {
      path: IOS_TRANSPORT_LEVEL_TEST_FILES[1],
      text: "var clients: GeneratedConvergedClientProvider",
    },
    { path: "ios/Tests/FeaturesTests/X.swift", text: "FetchDataClientTransport(transport: t)" },
    { path: "ios/Tests/FeaturesTests/Y.swift", text: "BffPostLibrary(clients: harness.clients)" },
    { path: "ios/Tests/FeaturesTests/Z.swift", text: "let clients = StubConvergedClients()" },
  ];
  assert.equal(findTransportLevelTestViolations(sources).length, 2);
});

test("iOS service tests use APIProtocol doubles, not the fetch-level transport (ADR 0011)", () => {
  const sources = collectSwiftSources("ios/Tests").map((relPath) => ({
    path: relPath,
    text: fs.readFileSync(path.join(ROOT, relPath), "utf8"),
  }));
  assert.ok(sources.length > 0, "no Swift sources found under ios/Tests");
  assert.deepEqual(findTransportLevelTestViolations(sources), [], `violates ${IOS_ADR}`);
});

// ADR 0014 (D-C): antd@6 static boundaries across @pcr/ui, admin-web, and testbench-web.
// Kept zero-dependency (Node built-ins only) so CI's contracts-and-redlines job runs without node_modules.
const ANTD6_SOURCE_ROOTS = ["packages/ui/src", "apps/admin-web/src", "apps/testbench/web/src"];
const ANTD6_APP_ONLY_PREFIXES = ["apps/admin-web/src/", "apps/testbench/web/src/"];
const ANTD6_NAMESPACE_IMPORT =
  /^\s*import\s+(?!type\b)\*\s+as\s+\w+\s+from\s+["'](?:antd|@ant-design\/icons)["']/gm;
const ANTD6_VALUE_IMPORT =
  /^\s*import\s+(?!type\b)\{([^}]+)\}\s+from\s+["'](antd|@ant-design\/cssinjs)["']/gm;
const ANTD6_STATIC_FEEDBACK_CHECKS = [
  {
    symbol: "message",
    pattern: /\bmessage\.(?:info|success|error|warning|loading|open|destroy)\s*\(/,
    reason: "deprecated static message.* call; use App.useApp()",
  },
  {
    symbol: "notification",
    pattern: /\bnotification\.(?:open|info|success|error|warning|destroy)\s*\(/,
    reason: "deprecated static notification.* call; use App.useApp()",
  },
  {
    symbol: "Modal",
    pattern: /\bModal\.(?:confirm|info|success|error|warning|destroyAll)\s*\(/,
    reason: "deprecated static Modal.* call; use App.useApp()",
  },
];
const ANTD6_DEPRECATED_BOOL_PROPS = [
  "destroyOnClose",
  "destroyTooltipOnHide",
  "destroyPopupOnHide",
  "dropdownMatchSelectWidth",
];
const ANTD6_DEPRECATED_VALUE_PROPS = [
  "bodyStyle",
  "headerStyle",
  "overlayStyle",
  "overlayInnerStyle",
  "overlayClassName",
  "dropdownStyle",
  "dropdownClassName",
  "popupClassName",
  "dropdownRender",
  "onDropdownVisibleChange",
  "iconPosition",
  "bordered",
];
const ANTD6_DEPRECATED_PROP_RE = new RegExp(
  `\\b(?:(${ANTD6_DEPRECATED_BOOL_PROPS.join("|")})(?=\\s*(?:=|\\/?>|\\s))|(${ANTD6_DEPRECATED_VALUE_PROPS.join("|")})\\s*=)`,
  "g",
);
const ANTD6_LEGACY_MIDDLE_SIZE_RE = /\bsize\s*=\s*["']middle["']/;
const ANTD6_BUTTON_GROUP_RE = /\bButton\.Group\b/;

function stripJsComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (block) => block.replace(/[^\n]/g, " "))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

function collectTsSources(relDir, results = []) {
  const absDir = path.join(ROOT, relDir);
  if (!fs.existsSync(absDir)) return results;
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const relPath = path.join(relDir, entry.name);
    if (entry.isDirectory()) {
      collectTsSources(relPath, results);
    } else if (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx")) {
      results.push(relPath);
    }
  }
  return results;
}

function addValueSpecifiers(specifiers, targetSet) {
  for (const rawItem of specifiers.split(",")) {
    const trimmed = rawItem.trim();
    if (!trimmed || trimmed.startsWith("type ")) continue;
    const importedName = trimmed.split(/\s+as\s+/)[0]?.trim();
    if (importedName) targetSet.add(importedName);
  }
}

function extractAntdValueImports(cleanCode) {
  const antdSymbols = new Set();
  const cssinjsSymbols = new Set();
  for (const match of cleanCode.matchAll(ANTD6_VALUE_IMPORT)) {
    const targetSet = match[2] === "antd" ? antdSymbols : cssinjsSymbols;
    addValueSpecifiers(match[1] ?? "", targetSet);
  }
  return { antdSymbols, cssinjsSymbols };
}

function isAppOnlySource(relPath) {
  return ANTD6_APP_ONLY_PREFIXES.some((prefix) => relPath.startsWith(prefix));
}

function checkAntd6ProviderBoundary(relPath, cleanCode, antdSymbols, cssinjsSymbols) {
  if (isAppOnlySource(relPath)) {
    if (antdSymbols.has("ConfigProvider") || cssinjsSymbols.has("StyleProvider")) {
      return [
        `${relPath}: apps must use @pcr/ui root provider instead of direct ConfigProvider/StyleProvider`,
      ];
    }
    return [];
  }
  if (
    antdSymbols.has("ConfigProvider") &&
    /<ConfigProvider\b(?![^>]*\blocale\s*=)/.test(cleanCode)
  ) {
    return [`${relPath}: ConfigProvider in @pcr/ui must explicitly set locale={zhCN}`];
  }
  return [];
}

function checkAntd6DeprecatedUsage(relPath, cleanCode, antdSymbols) {
  if (antdSymbols.size === 0) return [];
  const feedback = ANTD6_STATIC_FEEDBACK_CHECKS.filter(
    (check) => antdSymbols.has(check.symbol) && check.pattern.test(cleanCode),
  ).map((check) => `${relPath}: ${check.reason}`);
  const props = Array.from(
    cleanCode.matchAll(ANTD6_DEPRECATED_PROP_RE),
    (m) => `${relPath}: deprecated antd@6 prop "${m[1] ?? m[2]}"`,
  );
  const extras = [];
  if (ANTD6_BUTTON_GROUP_RE.test(cleanCode)) {
    extras.push(`${relPath}: deprecated Button.Group; use Space.Compact`);
  }
  if (ANTD6_LEGACY_MIDDLE_SIZE_RE.test(cleanCode)) {
    extras.push(`${relPath}: deprecated size="middle"; use size="medium" in antd@6`);
  }
  return [...feedback, ...extras, ...props];
}

function checkAntd6SingleFile(source) {
  const cleanCode = stripJsComments(source.text);
  const { antdSymbols, cssinjsSymbols } = extractAntdValueImports(cleanCode);
  const namespace = ANTD6_NAMESPACE_IMPORT.test(cleanCode)
    ? [`${source.path}: namespace import from antd/@ant-design/icons breaks tree-shaking`]
    : [];
  ANTD6_NAMESPACE_IMPORT.lastIndex = 0;
  return [
    ...namespace,
    ...checkAntd6ProviderBoundary(source.path, cleanCode, antdSymbols, cssinjsSymbols),
    ...checkAntd6DeprecatedUsage(source.path, cleanCode, antdSymbols),
  ];
}

function findAntd6SourceViolations(sources) {
  return sources.flatMap((source) => checkAntd6SingleFile(source));
}

test("antd@6 static rule check rejects deprecated APIs, namespace imports, and provider bypasses (negative cases)", () => {
  const offending = [
    {
      path: "apps/admin-web/src/BadImports.tsx",
      text: 'import * as antd from "antd";\nexport const x = antd;',
    },
    {
      path: "apps/admin-web/src/BadProvider.tsx",
      text: 'import { ConfigProvider } from "antd";\nexport const X = () => <ConfigProvider />;',
    },
    {
      path: "packages/ui/src/MissingLocale.tsx",
      text: 'import { ConfigProvider } from "antd";\nexport const X = () => <ConfigProvider theme={{}} />;',
    },
    {
      path: "apps/admin-web/src/BadStatic.tsx",
      text: 'import { message, Modal } from "antd";\nexport function run() { message.success("ok"); Modal.confirm({}); }',
    },
    {
      path: "apps/testbench/web/src/BadProps.tsx",
      text: 'import { Drawer, Table, Button } from "antd";\nexport const X = () => <><Drawer destroyOnClose bodyStyle={{}} /><Table size="middle" /><Button.Group /></>;',
    },
  ];
  const allowed = [
    {
      path: "packages/ui/src/RootProvider.tsx",
      text: [
        'import { StyleProvider } from "@ant-design/cssinjs";',
        'import { App as AntdApp, ConfigProvider } from "antd";',
        'import zhCN from "antd/locale/zh_CN";',
        "// Comment mentioning destroyOnClose and message.info must not trigger",
        "export const Root = () => <StyleProvider layer><ConfigProvider locale={zhCN}><AntdApp /></ConfigProvider></StyleProvider>;",
      ].join("\n"),
    },
    {
      path: "apps/admin-web/src/GoodView.tsx",
      text: [
        'import { App, Drawer, Table } from "antd";',
        "export const V = () => { const { message, modal } = App.useApp(); message.success('ok'); modal.confirm({}); return <><Drawer destroyOnHidden styles={{ body: {} }} /><Table size=\"medium\" /></>; };",
      ].join("\n"),
    },
    {
      path: "apps/admin-web/src/CustomComp.tsx",
      text: 'export const Custom = () => <MyWidget bordered={false} size="middle" />;',
    },
  ];
  assert.deepEqual(findAntd6SourceViolations(allowed), []);
  assert.equal(
    findAntd6SourceViolations(offending).length,
    9,
    findAntd6SourceViolations(offending).join("\n"),
  );
});

test("web frontend and @pcr/ui sources follow antd@6 rules (ADR 0014)", () => {
  assert.ok(fs.existsSync(path.join(ROOT, ANTD_MAJOR_ADR)), `${ANTD_MAJOR_ADR} is missing`);
  const sources = ANTD6_SOURCE_ROOTS.flatMap((root) => collectTsSources(root)).map((relPath) => ({
    path: relPath,
    text: fs.readFileSync(path.join(ROOT, relPath), "utf8"),
  }));
  assert.ok(sources.length > 0, "no TS/TSX sources found under web roots");
  assert.deepEqual(findAntd6SourceViolations(sources), [], `violates ${ANTD_MAJOR_ADR}`);
});
