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
    adr: "docs/adr/0014-web-ui-antd.md",
    packages: [
      "apps/admin-web/package.json",
      "apps/testbench/web/package.json",
      "packages/ui/package.json",
    ],
    forbidden: ["@refinedev/*", "react-hook-form"],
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

function zodMajorViolationsIn(pkgPath, pkg) {
  return [pkg.dependencies?.zod, pkg.devDependencies?.zod]
    .filter((spec) => typeof spec === "string" && !/^[\^~]?4(\.|$)/.test(spec))
    .map((spec) => `${pkgPath}: zod "${spec}" must be major 4 (${ZOD_MAJOR_ADR})`);
}

function antdMajorViolationsIn(pkgPath, pkg) {
  if (!ANTD_MAJOR_PACKAGES.has(pkgPath)) {
    return [];
  }
  const violations = [];
  for (const depName of ["antd", "@ant-design/icons"]) {
    for (const spec of [
      pkg.dependencies?.[depName],
      pkg.devDependencies?.[depName],
      pkg.peerDependencies?.[depName],
    ]) {
      if (typeof spec === "string" && !/^[\^~]?6(\.|$)/.test(spec)) {
        violations.push(`${pkgPath}: ${depName} "${spec}" must be major 6 (${ANTD_MAJOR_ADR})`);
      }
    }
  }
  return violations;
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
  const antdViolations = Object.entries(manifests).flatMap(([pkgPath, pkg]) =>
    antdMajorViolationsIn(pkgPath, pkg),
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

test("architecture dependency check rejects forbidden packages, zod 3, and antd 5 (negative cases)", () => {
  const violations = findArchitectureDependencyViolations({
    "apps/server/package.json": {
      dependencies: { fastify: "^5.0.0", ws: "^8.0.0", bull: "^4.0.0", zod: "^3.25.0" },
    },
    "apps/admin-web/package.json": {
      dependencies: { "@refinedev/core": "^4.0.0", "react-hook-form": "^7.54.0" },
    },
    "packages/ui/package.json": { devDependencies: { antd: "^5.24.0" } },
  });
  assert.equal(violations.length, 7, violations.join("\n"));
  assert.deepEqual(
    findArchitectureDependencyViolations({
      "apps/server/package.json": {
        dependencies: { hono: "^4.13.0", bullmq: "^6.0.0", zod: "^4.6.7" },
      },
      "apps/admin-web/package.json": {
        dependencies: {
          antd: "^6.0.0",
          "@ant-design/icons": "^6.0.0",
          "@tanstack/react-query": "^5.0.0",
        },
      },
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
