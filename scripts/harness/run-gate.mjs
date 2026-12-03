#!/usr/bin/env node
/**
 * Unified Deterministic Gate Runner & Build Log Denoiser (Converged Monorepo v2.9+).
 * Supports fast incremental `--suite auto` routing across `packages/*`, `apps/*`, `ios/`,
 * and legacy transition directories, plus full phase-end `--suite all` acceptance.
 * Automatically adapts to single-scheme (`PostCommentsReader`) or dual-bundle (`PostCommentsReaderCN` + `PostCommentsReaderIntl`) iOS configurations.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildXcodebuildArgs,
  collectStagedFiles,
  denoiseXcodeLog,
  resolveAvailableSimulatorName,
  resolveIosLayout,
  resolveIosUnitSchemes,
  resolveSpmCacheDir,
  runIosStaticChecks,
  runStep as runToolchainStep
} from '../lib/toolchain-exec.mjs';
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
  'ios',
  'eval'
];
const VALID_SUITES = new Set(['auto', 'all', ...ALL_SUITES]);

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
  return collectStagedFiles(ROOT, { explicitFilesArg });
}

function resolveAntiFalseGreenConfig(suites, { canariesOnly }) {
  const hasServer = suites.has('server');
  const hasPackages = suites.has('packages');
  const hasEval = suites.has('eval');
  if (!hasServer && !hasPackages && !hasEval) {
    return null;
  }
  if (hasEval && !canariesOnly) {
    return { scope: 'all', canariesOnly };
  }
  return { scope: 'server', canariesOnly };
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
    filePath.startsWith('.agents/') ||
    filePath.startsWith('.claude/')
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

  if (filePath.startsWith('eval/')) {
    suites.add('eval');
    suites.add('server');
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

function recordTelemetry({ label, elapsedMs, status, combined }) {
  recordGateEvent({
    source: 'run-gate',
    gate: label,
    suite: requestedSuite,
    status: status === 0 ? 'pass' : 'fail',
    duration_ms: elapsedMs,
    exit: status,
    reason_codes: status === 0 ? [] : extractReasonCodes(combined)
  });
}

function runStep(label, cmd, args, cwd = ROOT, customFilter = null) {
  return runToolchainStep(label, cmd, args, {
    cwd,
    tailLines: 45,
    formatFailure: customFilter,
    onComplete: recordTelemetry
  });
}

if (process.argv.includes('--print-ios-sim')) {
  process.stdout.write(`${resolveAvailableSimulatorName(activeRole)}\n`);
  process.exit(0);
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
  if (fs.existsSync(path.join(ROOT, 'scripts/verify-docs-ssot.mjs'))) {
    allPassed =
      runStep('Documentation SSOT & Link Gate', process.execPath, ['scripts/verify-docs-ssot.mjs']) && allPassed;
  }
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
    const ruleTests = ['scripts/check-harness-rules.test.mjs'];
    if (fs.existsSync(path.join(ROOT, 'scripts/harness-batch2.test.mjs'))) {
      ruleTests.push('scripts/harness-batch2.test.mjs');
    }
    if (fs.existsSync(path.join(ROOT, 'scripts/harness-batch3.test.mjs'))) {
      ruleTests.push('scripts/harness-batch3.test.mjs');
    }
    if (fs.existsSync(path.join(ROOT, 'scripts/harness-batch4.test.mjs'))) {
      ruleTests.push('scripts/harness-batch4.test.mjs');
    }
    if (fs.existsSync(path.join(ROOT, 'scripts/verify-docs-ssot.test.mjs'))) {
      ruleTests.push('scripts/verify-docs-ssot.test.mjs');
    }
    allPassed =
      runStep('Harness Rules & Guard Self-Tests', process.execPath, ['--test', ...ruleTests]) &&
      allPassed;
  }
  if (fs.existsSync(path.join(ROOT, 'scripts/verify-harness-inventory.test.mjs'))) {
    const invTests = ['scripts/verify-harness-inventory.test.mjs', 'scripts/gate-telemetry.test.mjs'];
    if (fs.existsSync(path.join(ROOT, 'scripts/toolchain-exec.test.mjs'))) {
      invTests.push('scripts/toolchain-exec.test.mjs');
    }
    allPassed =
      runStep('Harness Inventory & Gate Telemetry Self-Tests', process.execPath, ['--test', ...invTests]) &&
      allPassed;
  }
  if (fs.existsSync(path.join(ROOT, 'packages/contracts/package.json'))) {
    allPassed = runStep('Workspace Package Boundaries', 'pnpm', ['run', 'boundaries'], ROOT) && allPassed;
    allPassed =
      runStep('Contracts Codegen Drift Check', 'pnpm', ['exec', 'turbo', 'run', '//#contracts:check'], ROOT) &&
      allPassed;
  }
}

const SUITE_FILTER_SPECS = [
  { suite: 'packages', probe: 'packages/contracts/package.json', filter: () => './packages/*' },
  {
    suite: 'server',
    probe: 'apps/server/package.json',
    filter: (mode) => (mode === 'staged-incremental' ? '...@pcr/server' : '@pcr/server')
  },
  { suite: 'admin-web-v2', probe: 'apps/admin-web/package.json', filter: () => '@pcr/admin-web' },
  { suite: 'testbench', probe: 'apps/testbench/runner/package.json', filter: () => '@pcr/testbench-runner' },
  { suite: 'testbench', probe: 'apps/testbench/web/package.json', filter: () => '@pcr/testbench-web' }
];

function buildTsTurboArgs(activeSuites, mode) {
  const filters = SUITE_FILTER_SPECS.filter(
    (spec) => activeSuites.has(spec.suite) && fs.existsSync(path.join(ROOT, spec.probe))
  ).map((spec) => spec.filter(mode));
  if (filters.length === 0) return null;
  const needsBuild = activeSuites.has('admin-web-v2') || activeSuites.has('testbench');
  const tasks = needsBuild ? ['lint', 'typecheck', 'test', 'build'] : ['lint', 'typecheck', 'test'];
  return ['exec', 'turbo', 'run', ...tasks, ...filters.flatMap((f) => ['--filter', f])];
}

const tsTurboArgs = buildTsTurboArgs(suites, plan.mode);
if (tsTurboArgs) {
  const tsLabel = `Turborepo Workspace Gate (${[...suites]
    .filter((s) => ['packages', 'server', 'admin-web-v2', 'testbench'].includes(s))
    .join(', ')})`;
  allPassed = runStep(tsLabel, 'pnpm', tsTurboArgs, ROOT) && allPassed;
}

const iosLayout = resolveIosLayout(ROOT);

if (suites.has('ios') && iosLayout.exists) {
  const { iosDir, iosRelPrefix, projectYmlPath: iosProjectYml } = iosLayout;
  const spmCacheDir = resolveSpmCacheDir();
  allPassed =
    runIosStaticChecks({
      repoRoot: ROOT,
      iosDir,
      iosRelPrefix,
      xcodegenLabel: 'iOS XcodeGen Project Sync',
      onComplete: recordTelemetry
    }) && allPassed;

  const simName = resolveAvailableSimulatorName(activeRole);
  const schemesToRun = resolveIosUnitSchemes(iosProjectYml);
  for (const scheme of schemesToRun) {
    const testArgs = buildXcodebuildArgs({
      action: 'test',
      scheme,
      destination: `platform=iOS Simulator,name=${simName}`,
      spmCacheDir
    });
    allPassed =
      runStep(`iOS Simulator Build & Test [${scheme}] (${simName})`, 'xcodebuild', testArgs, iosDir, denoiseXcodeLog) &&
      allPassed;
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
      ['--no-warnings', 'eval/run_eval.mjs'],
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
