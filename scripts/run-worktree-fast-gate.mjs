#!/usr/bin/env node
/**
 * Linked Git Worktree Fast Pre-Commit Gate (`Workspace: "share"`).
 * Runs fast incremental redline checks, lint/typecheck/unit tests for touched TS packages,
 * and Simulator-free `xcodebuild build-for-testing` for `ios/` changes so multiple parallel
 * subagents can commit safely onto their shared worktree branches without Simulator contention
 * or losing uncommitted files if the temporary worktree directory is later cleaned up.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function resolveWorktreeRoot(startDir) {
  let curr = path.resolve(startDir);
  while (true) {
    if (fs.existsSync(path.join(curr, '.git'))) {
      return curr;
    }
    const parent = path.dirname(curr);
    if (parent === curr) break;
    curr = parent;
  }
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
}

const ROOT = resolveWorktreeRoot(process.cwd());
const filesIdx = process.argv.indexOf('--files');
const explicitFilesArg = filesIdx >= 0 ? process.argv[filesIdx + 1] : null;
const dryRun = process.argv.includes('--dry-run');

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
  if (res.status !== 0) return [];
  return (res.stdout || '')
    .split('\n')
    .map((l) => l.trim().replace(/\\/g, '/'))
    .filter(Boolean);
}

const PACKAGE_ROOT_FILES = new Set(['package.json', 'pnpm-workspace.yaml', 'turbo.json', 'biome.json']);

const WORKTREE_PREFIX_RULES = [
  { prefixes: ['packages/', 'contracts/'], check: 'packages' },
  {
    prefixes: ['apps/server/', 'config/', 'packages/contracts/', 'packages/config-schema/', 'packages/canonical-spec/'],
    check: 'server'
  },
  { prefixes: ['apps/admin-web/', 'packages/ui/', 'packages/contracts/'], check: 'admin-web' },
  {
    prefixes: ['apps/testbench/', 'evals/', 'config/', 'packages/contracts/', 'packages/config-schema/', 'packages/ui/'],
    check: 'testbench'
  },
  { prefixes: ['ios/', 'apps/ios/', 'packages/canonical-spec/vectors/'], check: 'ios-compile-only' }
];

function addChecksForFile(file, checks) {
  if (PACKAGE_ROOT_FILES.has(file)) {
    checks.add('packages');
    checks.add('server');
    checks.add('admin-web');
    checks.add('testbench');
    return;
  }
  for (const rule of WORKTREE_PREFIX_RULES) {
    if (rule.prefixes.some((prefix) => file.startsWith(prefix))) {
      checks.add(rule.check);
    }
  }
}

function classifyWorktreeChecks(files) {
  const checks = new Set(['redlines']);
  for (const file of files) {
    addChecksForFile(file, checks);
  }
  return checks;
}

function runStep(label, cmd, args, cwd = ROOT) {
  const start = Date.now();
  const res = spawnSync(cmd, args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, FORCE_COLOR: '0' },
    maxBuffer: 32 * 1024 * 1024
  });
  const ms = Date.now() - start;
  if (res.status === 0) {
    console.log(`[PASS] ${label} (${ms}ms)`);
    return true;
  }
  console.error(`[FAIL] ${label} (${ms}ms, exit=${res.status})`);
  const tail = `${res.stdout ?? ''}\n${res.stderr ?? ''}`
    .split('\n')
    .filter(Boolean)
    .slice(-35)
    .join('\n');
  console.error(tail);
  return false;
}

const stagedFiles = getStagedFiles();
if (stagedFiles.length === 0) {
  console.error('[FAIL] Worktree Fast Gate: zero staged files detected (empty commit blocked).');
  process.exit(1);
}

const checks = classifyWorktreeChecks(stagedFiles);
console.log(
  `[Worktree Fast Gate] staged=${stagedFiles.length} -> checks=[${[...checks].join(', ')}] (simulator-free)`
);

if (dryRun) {
  process.exit(0);
}

let ok = true;

const needsFullRedlines = stagedFiles.some(
  (f) => f.startsWith('contracts/') || f === 'docker-compose.yml' || f.endsWith('Dockerfile')
);
const redlineArgs = needsFullRedlines
  ? ['scripts/lint-redlines.mjs']
  : ['scripts/lint-redlines.mjs', '--files', stagedFiles.join(',')];
ok = runStep('Incremental Redlines & Contracts', process.execPath, redlineArgs) && ok;
ok = runStep('Test & Architecture Guardrails', process.execPath, ['scripts/verify-test-guardrails.mjs']) && ok;

const WORKTREE_TS_SPECS = [
  { check: 'packages', probe: 'packages/contracts/package.json', filter: './packages/*' },
  { check: 'server', probe: 'apps/server/package.json', filter: '...@pcr/server' },
  { check: 'admin-web', probe: 'apps/admin-web/package.json', filter: '@pcr/admin-web' },
  { check: 'testbench', probe: 'apps/testbench/runner/package.json', filter: '@pcr/testbench-runner' }
];

function buildWorktreeTurboArgs(activeChecks, staged) {
  const filters = WORKTREE_TS_SPECS.filter(
    (spec) => activeChecks.has(spec.check) && fs.existsSync(path.join(ROOT, spec.probe))
  ).map((spec) => spec.filter);
  const needsTbWeb =
    activeChecks.has('testbench') &&
    fs.existsSync(path.join(ROOT, 'apps/testbench/web/package.json')) &&
    staged.some((f) => f.startsWith('apps/testbench/web/') || f.startsWith('packages/ui/') || PACKAGE_ROOT_FILES.has(f));
  if (needsTbWeb) filters.push('@pcr/testbench-web');
  if (filters.length === 0) return null;
  return ['exec', 'turbo', 'run', 'lint', 'typecheck', 'test', ...filters.flatMap((f) => ['--filter', f])];
}

const worktreeTurboArgs = buildWorktreeTurboArgs(checks, stagedFiles);
if (worktreeTurboArgs) {
  ok = runStep('Turborepo Incremental Lint, Typecheck & Tests', 'pnpm', worktreeTurboArgs) && ok;
}

if (
  checks.has('packages') ||
  checks.has('server') ||
  checks.has('admin-web') ||
  checks.has('testbench') ||
  checks.has('ios-compile-only')
) {
  ok =
    runStep('Contract-Server-Consumer Route Alignment', process.execPath, [
      'scripts/verify-api-route-alignment.mjs',
    ]) && ok;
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

if (checks.has('ios-compile-only') && fs.existsSync(path.join(ROOT, 'ios/project.yml'))) {
  const iosDir = path.join(ROOT, 'ios');
  const projectYmlPath = path.join(iosDir, 'project.yml');
  const spmCacheDir = process.env.PCR_SPM_CACHE_DIR?.trim() || path.join(os.homedir(), 'Library/Caches/pcr-spm');
  ok = runStep('iOS SwiftLint Strict', 'swiftlint', ['lint', '--strict', '--quiet'], iosDir) && ok;
  ok =
    runStep(
      'iOS Swift-Format Strict',
      'xcrun',
      [
        'swift-format',
        'lint',
        '--strict',
        '--recursive',
        'ios/SharedKit',
        'ios/IngestKit',
        'ios/ShareExtension',
        'ios/App',
        'ios/Tests'
      ],
      ROOT
    ) && ok;
  ok = runStep('iOS XcodeGen Sync', 'xcodegen', ['generate', '--use-cache', '--quiet'], iosDir) && ok;
  for (const scheme of resolveIosUnitSchemes(projectYmlPath)) {
    ok =
      runStep(
        `iOS Generic Simulator Build-For-Testing [${scheme}] (Zero Simulator Boot)`,
        'xcodebuild',
        [
          'build-for-testing',
          '-skipPackagePluginValidation',
          '-project',
          'PostCommentsReader.xcodeproj',
          '-scheme',
          scheme,
          '-destination',
          'generic/platform=iOS Simulator',
          '-derivedDataPath',
          'DerivedData',
          '-clonedSourcePackagesDirPath',
          spmCacheDir,
          'CODE_SIGNING_ALLOWED=NO',
          '-quiet'
        ],
        iosDir
      ) && ok;
  }
}

if (!ok) {
  process.exit(1);
}
