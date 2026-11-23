#!/usr/bin/env node
/**
 * Unified Deterministic Gate Runner & Build Log Denoiser (Master Plan v1.3).
 * Compresses multi-thousand-line xcodebuild / test logs into concise, agent-readable
 * failure diagnostics so AI context windows never overflow with compiler noise.
 * Supports role-aware `--suite auto` routing and per-role Simulator device selection.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const suiteArgIdx = process.argv.indexOf('--suite');
const requestedSuite = suiteArgIdx >= 0 ? process.argv[suiteArgIdx + 1] : 'all';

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

function resolveEffectiveSuites(suiteArg, role) {
  if (suiteArg !== 'auto') {
    return suiteArg === 'all' ? ['redlines', 'bff', 'ai', 'admin', 'ios', 'eval'] : [suiteArg];
  }
  if (role === 'ios-ingest' || role === 'ios-audio' || role === 'ios-ui') {
    return ['redlines', 'ios'];
  }
  if (role === 'backend-bff') {
    return ['redlines', 'bff'];
  }
  if (role === 'backend-ai') {
    return ['redlines', 'ai'];
  }
  if (role === 'admin-server') {
    return ['redlines', 'admin-server'];
  }
  if (role === 'admin-web') {
    return ['redlines', 'admin-web'];
  }
  if (role === 'verifier') {
    return ['redlines', 'eval'];
  }
  return ['redlines', 'bff', 'ai', 'admin', 'ios', 'eval'];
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

function denoiseXcodeLog(raw) {
  const keyLines = raw
    .split('\n')
    .filter((line) =>
      /(\berror:|\bfatal error:|Test Case .* failed|XCTAssert|Executed \d+ tests|BUILD FAILED|TEST FAILED)/i.test(line)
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

const suites = new Set(resolveEffectiveSuites(requestedSuite, activeRole));
let allPassed = true;

if (suites.has('redlines')) {
  allPassed = runStep('Contracts & Redline Gate', process.execPath, ['scripts/lint-redlines.mjs']) && allPassed;
}

if (suites.has('bff') && fs.existsSync(path.join(ROOT, 'backend-bff/package.json'))) {
  const bffDir = path.join(ROOT, 'backend-bff');
  allPassed = runStep('BFF Biome Lint', 'pnpm', ['run', 'lint'], bffDir) && allPassed;
  allPassed = runStep('BFF TypeScript Strict Check', 'pnpm', ['run', 'typecheck'], bffDir) && allPassed;
  allPassed = runStep('BFF Vitest Suite', 'pnpm', ['test'], bffDir) && allPassed;
}

if (suites.has('ai') && fs.existsSync(path.join(ROOT, 'backend-orchestrator/pyproject.toml'))) {
  const aiDir = path.join(ROOT, 'backend-orchestrator');
  allPassed = runStep('AI Orchestrator Ruff Check', 'uv', ['run', 'ruff', 'check', '.'], aiDir) && allPassed;
  allPassed = runStep('AI Orchestrator Mypy Strict', 'uv', ['run', 'mypy', '--strict', 'src', 'tests'], aiDir) && allPassed;
  allPassed = runStep('AI Orchestrator Pytest Suite', 'uv', ['run', 'pytest', '-q'], aiDir) && allPassed;
}

if ((suites.has('admin') || suites.has('admin-server')) && fs.existsSync(path.join(ROOT, 'admin-console/server/package.json'))) {
  const srvDir = path.join(ROOT, 'admin-console/server');
  allPassed = runStep('Admin Server Biome Lint', 'pnpm', ['run', 'lint'], srvDir) && allPassed;
  allPassed = runStep('Admin Server TypeScript Strict Check', 'pnpm', ['run', 'typecheck'], srvDir) && allPassed;
  allPassed = runStep('Admin Server Vitest Suite', 'pnpm', ['test'], srvDir) && allPassed;
}

if ((suites.has('admin') || suites.has('admin-web')) && fs.existsSync(path.join(ROOT, 'admin-console/web/package.json'))) {
  const webDir = path.join(ROOT, 'admin-console/web');
  allPassed = runStep('Admin Web Biome Lint', 'pnpm', ['run', 'lint'], webDir) && allPassed;
  allPassed = runStep('Admin Web TypeScript Strict Check', 'pnpm', ['run', 'typecheck'], webDir) && allPassed;
  allPassed = runStep('Admin Web Vitest Suite', 'pnpm', ['test'], webDir) && allPassed;
  allPassed = runStep('Admin Web Production Build', 'pnpm', ['run', 'build'], webDir) && allPassed;
}

if (suites.has('ios') && fs.existsSync(path.join(ROOT, 'ios/project.yml'))) {
  const iosDir = path.join(ROOT, 'ios');
  allPassed = runStep('iOS SwiftLint Strict', 'swiftlint', ['lint', '--strict', '--quiet'], iosDir) && allPassed;
  allPassed =
    runStep(
      'iOS Swift-Format Strict',
      'xcrun',
      ['swift-format', 'lint', '--strict', '--recursive', 'ios/SharedKit', 'ios/IngestKit', 'ios/ShareExtension', 'ios/App', 'ios/Tests'],
      ROOT
    ) && allPassed;
  allPassed = runStep('iOS XcodeGen Project Sync', 'xcodegen', ['generate', '--quiet'], iosDir) && allPassed;
  const simName = resolveAvailableSimulatorName(activeRole);
  allPassed =
    runStep(
      `iOS Simulator Build & XCTest (${simName})`,
      'xcodebuild',
      [
        'test',
        '-project',
        'PostCommentsReader.xcodeproj',
        '-scheme',
        'PostCommentsReader',
        '-destination',
        `platform=iOS Simulator,name=${simName}`,
        '-derivedDataPath',
        'DerivedData',
        'CODE_SIGNING_ALLOWED=NO',
        '-quiet'
      ],
      iosDir,
      denoiseXcodeLog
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

if (
  (suites.has('redlines') || suites.has('bff') || suites.has('ai') || suites.has('eval')) &&
  fs.existsSync(path.join(ROOT, 'scripts/harness/verify-anti-false-green.mjs'))
) {
  allPassed =
    runStep('Anti-False-Green Coverage & Mutation Canary Gate', process.execPath, [
      'scripts/harness/verify-anti-false-green.mjs'
    ]) && allPassed;
}

if (!allPassed) {
  process.exit(1);
}
