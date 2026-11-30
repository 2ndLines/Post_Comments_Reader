#!/usr/bin/env node
/**
 * Unified Deterministic Gate Runner & Build Log Denoiser (Converged Monorepo v2.9+).
 * Supports fast incremental `--suite auto` routing across `packages/*`, `apps/*`, `ios/`,
 * and legacy transition directories, plus full phase-end `--suite all` acceptance.
 * Automatically adapts to single-scheme (`PostCommentsReader`) or dual-bundle (`PostCommentsReaderCN` + `PostCommentsReaderIntl`) iOS configurations.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractReasonCodes, recordGateEvent } from './gate-telemetry.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const suiteArgIdx = process.argv.indexOf('--suite');
const requestedSuite = suiteArgIdx >= 0 ? process.argv[suiteArgIdx + 1] : 'all';
const filesArgIdx = process.argv.indexOf('--files');
const explicitFilesArg = filesArgIdx >= 0 ? process.argv[filesArgIdx + 1] : null;
const dryRun = process.argv.includes('--dry-run');

const ALL_SUITES = [
  'redlines',
  'monorepo-deps',
  'packages',
  'server',
  'admin-web-v2',
  'testbench',
  'bff',
  'ai',
  'workbench-web',
  'workbench-ext',
  'admin',
  'ios',
  'eval'
];
const VALID_SUITES = new Set(['auto', 'all', ...ALL_SUITES, 'admin-server', 'admin-web']);

if (suiteArgIdx >= 0 && (!requestedSuite || requestedSuite.startsWith('--'))) {
  console.error(`[FAIL] Missing value for --suite. Valid suites: ${[...VALID_SUITES].join(', ')}`);
  process.exit(1);
}
if (!VALID_SUITES.has(requestedSuite)) {
  console.error(`[FAIL] Unknown --suite "${requestedSuite}". Valid suites: ${[...VALID_SUITES].join(', ')}`);
  process.exit(1);
}

function resolveActiveRole() {
  if (process.env.PCR_AGENT_ROLE) {
    return process.env.PCR_AGENT_ROLE.trim();
  }
  const roleFile = path.join(ROOT, '.swarm_role');
  if (fs.existsSync(roleFile)) {
    return fs.readFileSync(roleFile, 'utf8').trim();
  }
  return null;
}

const activeRole = resolveActiveRole();

function getStagedFiles() {
  if (explicitFilesArg !== null) {
    return explicitFilesArg
      .split(',')
      .map((s) => s.trim().replace(/\\/g, '/'))
      .filter(Boolean);
  }
  const res = spawnSync('git', ['diff', '--cached', '--name-only', '--diff-filter=ACMRD'], {
    cwd: ROOT,
    encoding: 'utf8'
  });
  if (res.status !== 0) {
    return [];
  }
  return (res.stdout || '')
    .split('\n')
    .map((line) => line.trim().replace(/\\/g, '/'))
    .filter(Boolean);
}

function resolveAntiFalseGreenConfig(suites, { canariesOnly }) {
  const hasBff = suites.has('bff');
  const hasAi = suites.has('ai');
  const hasEval = suites.has('eval');
  if (!hasBff && !hasAi && !hasEval) {
    return null;
  }
  if ((hasBff && hasAi) || (hasEval && !canariesOnly)) {
    return { scope: 'all', canariesOnly };
  }
  if (hasBff) {
    return { scope: 'bff', canariesOnly };
  }
  if (hasAi) {
    return { scope: 'ai', canariesOnly };
  }
  return { scope: 'all', canariesOnly };
}

function mapStagedFileToSuites(filePath, suites) {
  if (
    filePath === 'package.json' ||
    filePath === 'pnpm-workspace.yaml' ||
    filePath === 'pnpm-lock.yaml' ||
    filePath === 'turbo.json' ||
    filePath === 'biome.json' ||
    filePath.startsWith('packages/tooling/')
  ) {
    suites.add('monorepo-deps');
    suites.add('packages');
    suites.add('server');
    suites.add('admin-web-v2');
    suites.add('testbench');
    return;
  }

  if (
    filePath.startsWith('scripts/') ||
    filePath.startsWith('.githooks/') ||
    filePath.startsWith('.github/') ||
    filePath === 'Makefile' ||
    filePath.startsWith('.agents/')
  ) {
    suites.add('monorepo-deps');
    return;
  }

  if (filePath.startsWith('packages/canonical-spec/vectors/')) {
    suites.add('monorepo-deps');
    suites.add('packages');
    suites.add('server');
    suites.add('ios');
    return;
  }

  if (filePath.startsWith('packages/canonical-spec/')) {
    suites.add('monorepo-deps');
    suites.add('packages');
    suites.add('server');
    return;
  }

  if (filePath.startsWith('contracts/') || filePath.startsWith('packages/contracts/')) {
    suites.add('monorepo-deps');
    suites.add('packages');
    suites.add('server');
    suites.add('admin-web-v2');
    suites.add('testbench');
    if (filePath.startsWith('contracts/')) {
      suites.add('bff');
    }
    return;
  }

  if (filePath.startsWith('packages/config-schema/') || filePath.startsWith('config/')) {
    suites.add('packages');
    suites.add('server');
    suites.add('testbench');
    return;
  }

  if (filePath.startsWith('packages/ui/')) {
    suites.add('packages');
    suites.add('admin-web-v2');
    suites.add('testbench');
    return;
  }

  if (filePath.startsWith('apps/server/')) {
    suites.add('server');
    return;
  }

  if (filePath.startsWith('apps/admin-web/')) {
    suites.add('admin-web-v2');
    return;
  }

  if (filePath.startsWith('apps/testbench/') || filePath.startsWith('evals/')) {
    suites.add('testbench');
    return;
  }

  if (filePath.startsWith('ios/') || filePath.startsWith('apps/ios/')) {
    suites.add('ios');
    return;
  }

  if (filePath.startsWith('backend-bff/')) {
    suites.add('bff');
    suites.add('eval');
  } else if (filePath.startsWith('backend-orchestrator/')) {
    suites.add('ai');
    suites.add('eval');
  } else if (filePath.startsWith('tools/workbench/web/')) {
    suites.add('workbench-web');
  } else if (
    filePath.startsWith('tools/workbench/extension/') ||
    /^tools\/workbench\/[^/]+\.(?:js|mjs)$/.test(filePath)
  ) {
    suites.add('workbench-ext');
  } else if (/^tools\/workbench\/[^/]+\.py$/.test(filePath)) {
    suites.add('ai');
  } else if (filePath.startsWith('admin-console/server/')) {
    suites.add('admin-server');
  } else if (filePath.startsWith('admin-console/web/')) {
    suites.add('admin-web');
  } else if (filePath.startsWith('admin-console/')) {
    suites.add('admin');
  } else if (filePath.startsWith('eval/')) {
    suites.add('eval');
    suites.add('bff');
    suites.add('ai');
  }
}

function resolvePlan(suiteArg, role) {
  if (suiteArg === 'all') {
    const suites = new Set(ALL_SUITES);
    return {
      mode: 'full',
      reason: 'explicit --suite all',
      suites,
      antiFalseGreen: { scope: 'all', canariesOnly: false }
    };
  }

  if (suiteArg !== 'auto') {
    const suites = new Set([suiteArg]);
    return {
      mode: 'explicit',
      reason: `explicit --suite ${suiteArg}`,
      suites,
      antiFalseGreen: resolveAntiFalseGreenConfig(suites, { canariesOnly: false })
    };
  }

  const roleSuitesMap = {
    packages: ['redlines', 'monorepo-deps', 'packages'],
    server: ['redlines', 'server'],
    'admin-web': ['redlines', 'admin-web-v2'],
    testbench: ['redlines', 'testbench'],
    'ios-build': ['redlines', 'ios'],
    'ios-ingest': ['redlines', 'ios'],
    'ios-audio': ['redlines', 'ios'],
    'ios-ui': ['redlines', 'ios'],
    'backend-bff': ['redlines', 'bff'],
    'backend-ai': ['redlines', 'ai'],
    'admin-server': ['redlines', 'admin-server'],
    'workbench-web': ['redlines', 'workbench-web'],
    verifier: ['redlines', 'testbench', 'eval']
  };

  if (role && roleSuitesMap[role]) {
    const suites = new Set(roleSuitesMap[role]);
    return {
      mode: `role:${role}`,
      reason: `active role=${role}`,
      suites,
      antiFalseGreen: resolveAntiFalseGreenConfig(suites, { canariesOnly: true })
    };
  }

  const stagedFiles = getStagedFiles();
  if (stagedFiles.length === 0) {
    return {
      mode: 'full-fallback',
      reason: 'no staged files detected; running full gate',
      suites: new Set(ALL_SUITES),
      antiFalseGreen: { scope: 'all', canariesOnly: false }
    };
  }

  const suites = new Set(['redlines']);
  for (const filePath of stagedFiles) {
    mapStagedFileToSuites(filePath, suites);
  }

  return {
    mode: 'staged-incremental',
    reason: `${stagedFiles.length} staged file(s)`,
    suites,
    antiFalseGreen: resolveAntiFalseGreenConfig(suites, { canariesOnly: true })
  };
}

function runStep(label, cmd, args, cwd = ROOT, customFilter = null) {
  const start = Date.now();
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, FORCE_COLOR: '0' },
    maxBuffer: 32 * 1024 * 1024
  });
  const elapsedMs = Date.now() - start;
  const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  recordGateEvent({
    source: 'run-gate',
    gate: label,
    suite: requestedSuite,
    status: res.status === 0 ? 'pass' : 'fail',
    duration_ms: elapsedMs,
    exit: res.status,
    reason_codes: res.status === 0 ? [] : extractReasonCodes(combined)
  });

  if (res.status === 0) {
    console.log(`[PASS] ${label} (${elapsedMs}ms)`);
    return true;
  }

  console.error(`[FAIL] ${label} (${elapsedMs}ms, exit=${res.status})`);
  if (customFilter) {
    console.error(customFilter(combined));
  } else {
    const compact = combined
      .split('\n')
      .map((l) => l.trimEnd())
      .filter(Boolean)
      .slice(-45)
      .join('\n');
    console.error(compact);
  }
  return false;
}

function runWorkbenchExtensionSyntaxCheck() {
  const start = Date.now();
  const candidates = [];
  const extDir = path.join(ROOT, 'tools/workbench/extension');
  if (fs.existsSync(extDir)) {
    for (const entry of fs.readdirSync(extDir)) {
      if (entry.endsWith('.js') || entry.endsWith('.mjs')) {
        candidates.push(path.join(extDir, entry));
      }
    }
  }
  for (const rel of ['tools/workbench/server.mjs', 'tools/workbench/macos-native-bridge.mjs']) {
    const full = path.join(ROOT, rel);
    if (fs.existsSync(full)) {
      candidates.push(full);
    }
  }

  for (const filePath of candidates) {
    const res = spawnSync(process.execPath, ['--check', filePath], {
      cwd: ROOT,
      encoding: 'utf8'
    });
    if (res.status !== 0) {
      const elapsedMs = Date.now() - start;
      console.error(`[FAIL] Workbench Extension & Bridge JS Syntax (${elapsedMs}ms)`);
      console.error(`${path.relative(ROOT, filePath)}:\n${res.stderr || res.stdout}`);
      return false;
    }
  }
  const elapsedMs = Date.now() - start;
  console.log(`[PASS] Workbench Extension & Bridge JS Syntax (${candidates.length} files, ${elapsedMs}ms)`);
  return true;
}

function denoiseXcodeLog(raw) {
  const keyLines = raw
    .split('\n')
    .filter((line) =>
      /(\berror:|\bfatal error:|Test Case .* failed|✘ Test .* failed|XCTAssert|Executed \d+ tests|BUILD FAILED|TEST FAILED)/i.test(
        line
      )
    );
  if (keyLines.length > 0) {
    return keyLines.slice(0, 40).join('\n');
  }
  return raw.split('\n').slice(-35).join('\n');
}

function resolveAvailableSimulatorName(role) {
  if (process.env.IOS_SIM_NAME) return process.env.IOS_SIM_NAME;
  const preferredOrderByRole = {
    'ios-ingest': ['iPhone 18 Pro', 'iPhone 17 Pro', 'iPhone 17'],
    'ios-audio': ['iPhone 17', 'iPhone 17e', 'iPhone Air', 'iPhone 18 Pro']
  };
  const fallbackOrder = ['iPhone 18 Pro Max', 'iPhone 18 Pro', 'iPhone 17', 'iPhone Air'];
  const preferredList = preferredOrderByRole[role] ?? fallbackOrder;

  const simRes = spawnSync('xcrun', ['simctl', 'list', 'devices', 'available', '-j'], { encoding: 'utf8' });
  if (simRes.status === 0) {
    try {
      const parsed = JSON.parse(simRes.stdout);
      const availableNames = [];
      for (const runtime of Object.keys(parsed.devices || {})) {
        if (!runtime.includes('iOS')) continue;
        for (const device of parsed.devices[runtime] || []) {
          if (device.isAvailable && device.name.startsWith('iPhone')) {
            availableNames.push(device.name);
          }
        }
      }
      for (const candidate of preferredList) {
        if (availableNames.includes(candidate)) return candidate;
      }
      if (availableNames.length > 0) return availableNames[0];
    } catch {
      // fallback below
    }
  }
  return 'iPhone 18 Pro';
}

function resolveIosUnitSchemes(projectYmlPath) {
  const raw = fs.readFileSync(projectYmlPath, 'utf8');
  const hasCn = /^\s{2}PostCommentsReaderCN\s*:/m.test(raw);
  const hasIntl = /^\s{2}PostCommentsReaderIntl\s*:/m.test(raw);
  if (hasCn && hasIntl) {
    return ['PostCommentsReaderCN', 'PostCommentsReaderIntl'];
  }
  return ['PostCommentsReader'];
}

const plan = resolvePlan(requestedSuite, activeRole);
const suites = plan.suites;
const afgLabel = plan.antiFalseGreen
  ? `${plan.antiFalseGreen.canariesOnly ? 'canaries-only' : 'full'}(${plan.antiFalseGreen.scope})`
  : 'skipped';
console.log(
  `[Gate Router] mode=${plan.mode} (${plan.reason}) -> suites=[${[...suites].join(', ')}] anti_false_green=${afgLabel}`
);

if (dryRun) {
  process.exit(0);
}

let allPassed = true;

if (suites.has('redlines')) {
  allPassed = runStep('Contracts & Redline Gate', process.execPath, ['scripts/lint-redlines.mjs']) && allPassed;
  if (fs.existsSync(path.join(ROOT, 'scripts/verify-module-inventory.mjs'))) {
    allPassed =
      runStep('Module Inventory & Spec Convergence Gate', process.execPath, ['scripts/verify-module-inventory.mjs']) &&
      allPassed;
  }
}

if (suites.has('monorepo-deps') && fs.existsSync(path.join(ROOT, 'scripts/check-workspace-deps.test.mjs'))) {
  allPassed =
    runStep('Monorepo Dependency Alignment', process.execPath, ['--test', 'scripts/check-workspace-deps.test.mjs']) &&
    allPassed;
  if (fs.existsSync(path.join(ROOT, 'scripts/check-harness-rules.test.mjs'))) {
    allPassed =
      runStep('Harness Rules & Guard Self-Tests', process.execPath, ['--test', 'scripts/check-harness-rules.test.mjs']) &&
      allPassed;
  }
  if (fs.existsSync(path.join(ROOT, 'scripts/verify-harness-inventory.test.mjs'))) {
    allPassed =
      runStep('Harness Inventory & Gate Telemetry Self-Tests', process.execPath, [
        '--test',
        'scripts/verify-harness-inventory.test.mjs',
        'scripts/gate-telemetry.test.mjs'
      ]) && allPassed;
  }
  if (fs.existsSync(path.join(ROOT, 'packages/contracts/package.json'))) {
    allPassed = runStep('Contracts Codegen Drift Check', 'pnpm', ['contracts:check'], ROOT) && allPassed;
  }
}

if (suites.has('packages') && fs.existsSync(path.join(ROOT, 'packages/contracts/package.json'))) {
  allPassed = runStep('Shared Packages Lint', 'pnpm', ['--filter', './packages/*', 'run', 'lint'], ROOT) && allPassed;
  allPassed =
    runStep('Shared Packages Typecheck', 'pnpm', ['--filter', './packages/*', 'run', 'typecheck'], ROOT) && allPassed;
  allPassed = runStep('Shared Packages Unit Tests', 'pnpm', ['--filter', './packages/*', 'run', 'test'], ROOT) && allPassed;
}

if (suites.has('server') && fs.existsSync(path.join(ROOT, 'apps/server/package.json'))) {
  allPassed = runStep('Converged Server Biome Lint', 'pnpm', ['--filter', '@pcr/server', 'run', 'lint'], ROOT) && allPassed;
  allPassed =
    runStep('Converged Server TypeScript Check', 'pnpm', ['--filter', '@pcr/server', 'run', 'typecheck'], ROOT) &&
    allPassed;
  allPassed = runStep('Converged Server Vitest Suite', 'pnpm', ['--filter', '@pcr/server', 'run', 'test'], ROOT) && allPassed;
}

if (suites.has('admin-web-v2') && fs.existsSync(path.join(ROOT, 'apps/admin-web/package.json'))) {
  allPassed =
    runStep('Converged Admin Web Biome Lint', 'pnpm', ['--filter', '@pcr/admin-web', 'run', 'lint'], ROOT) && allPassed;
  allPassed =
    runStep('Converged Admin Web TypeScript Check', 'pnpm', ['--filter', '@pcr/admin-web', 'run', 'typecheck'], ROOT) &&
    allPassed;
  allPassed =
    runStep('Converged Admin Web Vitest Suite', 'pnpm', ['--filter', '@pcr/admin-web', 'run', 'test'], ROOT) && allPassed;
  allPassed =
    runStep('Converged Admin Web Build', 'pnpm', ['--filter', '@pcr/admin-web', 'run', 'build'], ROOT) && allPassed;
}

if (suites.has('testbench') && fs.existsSync(path.join(ROOT, 'apps/testbench/runner/package.json'))) {
  allPassed =
    runStep('Testbench Runner Lint & Typecheck', 'pnpm', ['--filter', '@pcr/testbench-runner', 'run', 'lint'], ROOT) &&
    runStep('Testbench Runner TypeScript Check', 'pnpm', ['--filter', '@pcr/testbench-runner', 'run', 'typecheck'], ROOT) &&
    runStep('Testbench Runner Vitest Suite', 'pnpm', ['--filter', '@pcr/testbench-runner', 'run', 'test'], ROOT) &&
    allPassed;
  if (fs.existsSync(path.join(ROOT, 'apps/testbench/web/package.json'))) {
    allPassed =
      runStep('Testbench Web Lint', 'pnpm', ['--filter', '@pcr/testbench-web', 'run', 'lint'], ROOT) &&
      runStep('Testbench Web TypeScript Check', 'pnpm', ['--filter', '@pcr/testbench-web', 'run', 'typecheck'], ROOT) &&
      runStep('Testbench Web Vitest Suite', 'pnpm', ['--filter', '@pcr/testbench-web', 'run', 'test'], ROOT) &&
      runStep('Testbench Web Build', 'pnpm', ['--filter', '@pcr/testbench-web', 'run', 'build'], ROOT) &&
      allPassed;
  }
}

if (suites.has('bff') && fs.existsSync(path.join(ROOT, 'backend-bff/package.json'))) {
  const bffDir = path.join(ROOT, 'backend-bff');
  allPassed = runStep('Legacy BFF Biome Lint', 'pnpm', ['run', 'lint'], bffDir) && allPassed;
  allPassed = runStep('Legacy BFF TypeScript Strict Check', 'pnpm', ['run', 'typecheck'], bffDir) && allPassed;
  allPassed = runStep('Legacy BFF Vitest Suite', 'pnpm', ['test'], bffDir) && allPassed;
}

if (suites.has('ai') && fs.existsSync(path.join(ROOT, 'backend-orchestrator/pyproject.toml'))) {
  const aiDir = path.join(ROOT, 'backend-orchestrator');
  allPassed = runStep('AI Orchestrator Ruff Check', 'uv', ['run', 'ruff', 'check', '.'], aiDir) && allPassed;
  allPassed = runStep('AI Orchestrator Mypy Strict', 'uv', ['run', 'mypy', '--strict', 'src', 'tests'], aiDir) && allPassed;
  allPassed = runStep('AI Orchestrator Pytest Suite', 'uv', ['run', 'pytest', '-q'], aiDir) && allPassed;
}

if (suites.has('workbench-web') && fs.existsSync(path.join(ROOT, 'tools/workbench/web/package.json'))) {
  const wbDir = path.join(ROOT, 'tools/workbench/web');
  allPassed = runStep('Workbench Web Biome Lint', 'pnpm', ['run', 'lint'], wbDir) && allPassed;
  allPassed = runStep('Workbench Web TypeScript Strict Check', 'pnpm', ['run', 'typecheck'], wbDir) && allPassed;
  allPassed = runStep('Workbench Web Unit Tests', 'pnpm', ['test'], wbDir) && allPassed;
  allPassed = runStep('Workbench Web Production Build', 'pnpm', ['run', 'build'], wbDir) && allPassed;
}

if (suites.has('workbench-ext')) {
  allPassed = runWorkbenchExtensionSyntaxCheck() && allPassed;
}

if (
  (suites.has('admin') || suites.has('admin-server')) &&
  fs.existsSync(path.join(ROOT, 'admin-console/server/package.json'))
) {
  const srvDir = path.join(ROOT, 'admin-console/server');
  allPassed = runStep('Legacy Admin Server Biome Lint', 'pnpm', ['run', 'lint'], srvDir) && allPassed;
  allPassed = runStep('Legacy Admin Server TypeScript Check', 'pnpm', ['run', 'typecheck'], srvDir) && allPassed;
  allPassed = runStep('Legacy Admin Server Vitest Suite', 'pnpm', ['test'], srvDir) && allPassed;
}

if (
  (suites.has('admin') || suites.has('admin-web')) &&
  fs.existsSync(path.join(ROOT, 'admin-console/web/package.json'))
) {
  const webDir = path.join(ROOT, 'admin-console/web');
  allPassed = runStep('Legacy Admin Web Biome Lint', 'pnpm', ['run', 'lint'], webDir) && allPassed;
  allPassed = runStep('Legacy Admin Web TypeScript Check', 'pnpm', ['run', 'typecheck'], webDir) && allPassed;
  allPassed = runStep('Legacy Admin Web Vitest Suite', 'pnpm', ['test'], webDir) && allPassed;
  allPassed = runStep('Legacy Admin Web Production Build', 'pnpm', ['run', 'build'], webDir) && allPassed;
}

const iosProjectYml = fs.existsSync(path.join(ROOT, 'apps/ios/project.yml'))
  ? path.join(ROOT, 'apps/ios/project.yml')
  : path.join(ROOT, 'ios/project.yml');

if (suites.has('ios') && fs.existsSync(iosProjectYml)) {
  const iosDir = path.dirname(iosProjectYml);
  const iosRelPrefix = path.relative(ROOT, iosDir).replace(/\\/g, '/');
  allPassed = runStep('iOS SwiftLint Strict', 'swiftlint', ['lint', '--strict', '--quiet'], iosDir) && allPassed;
  allPassed =
    runStep(
      'iOS Swift-Format Strict',
      'xcrun',
      [
        'swift-format',
        'lint',
        '--strict',
        '--recursive',
        `${iosRelPrefix}/SharedKit`,
        `${iosRelPrefix}/IngestKit`,
        `${iosRelPrefix}/ShareExtension`,
        `${iosRelPrefix}/App`,
        `${iosRelPrefix}/Tests`
      ],
      ROOT
    ) && allPassed;
  allPassed = runStep('iOS XcodeGen Project Sync', 'xcodegen', ['generate', '--quiet'], iosDir) && allPassed;

  const simName = resolveAvailableSimulatorName(activeRole);
  const schemesToRun = resolveIosUnitSchemes(iosProjectYml);
  for (const scheme of schemesToRun) {
    allPassed =
      runStep(
        `iOS Simulator Build & Test [${scheme}] (${simName})`,
        'xcodebuild',
        [
          'test',
          '-project',
          'PostCommentsReader.xcodeproj',
          '-scheme',
          scheme,
          '-destination',
          `platform=iOS Simulator,name=${simName}`,
          '-derivedDataPath',
          'DerivedData',
          // Build-tool plugin (swift-openapi-generator, D-I); owner-approved.
          '-skipPackagePluginValidation',
          'CODE_SIGNING_ALLOWED=NO',
          '-quiet'
        ],
        iosDir,
        denoiseXcodeLog
      ) && allPassed;
  }

  if (fs.existsSync(path.join(ROOT, 'scripts/verify-ios-cn-binary.sh')) && schemesToRun.includes('PostCommentsReaderCN')) {
    allPassed =
      runStep('iOS CN Binary Isolation Gate', 'bash', ['scripts/verify-ios-cn-binary.sh'], ROOT) && allPassed;
  }
}

const needsApiRouteAlignment =
  suites.has('packages') ||
  suites.has('server') ||
  suites.has('admin-web-v2') ||
  suites.has('testbench') ||
  suites.has('ios');
if (needsApiRouteAlignment && fs.existsSync(path.join(ROOT, 'scripts/verify-api-route-alignment.mjs'))) {
  allPassed =
    runStep(
      'API Route Alignment & Real-Process Smoke',
      process.execPath,
      ['scripts/verify-api-route-alignment.mjs'],
      ROOT
    ) && allPassed;
}

if (suites.has('eval') && fs.existsSync(path.join(ROOT, 'eval/run_eval.mjs'))) {
  allPassed =
    runStep(
      'Golden Evaluation Gate',
      process.execPath,
      ['--experimental-transform-types', '--no-warnings', 'eval/run_eval.mjs'],
      ROOT
    ) && allPassed;
}

if (plan.antiFalseGreen && fs.existsSync(path.join(ROOT, 'scripts/harness/verify-anti-false-green.mjs'))) {
  const afgArgs = ['scripts/harness/verify-anti-false-green.mjs', '--scope', plan.antiFalseGreen.scope];
  if (plan.antiFalseGreen.canariesOnly) {
    afgArgs.push('--canaries-only');
  }
  const label = plan.antiFalseGreen.canariesOnly
    ? `Anti-False-Green Fault Canaries (${plan.antiFalseGreen.scope})`
    : `Anti-False-Green Coverage & Mutation Canary Gate (${plan.antiFalseGreen.scope})`;
  allPassed = runStep(label, process.execPath, afgArgs) && allPassed;
}

if (!allPassed) {
  process.exit(1);
}
