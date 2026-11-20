#!/usr/bin/env node
/**
 * Unified Deterministic Gate Runner & Build Log Denoiser (Master Plan v1.3).
 * Compresses multi-thousand-line xcodebuild / test logs into concise, agent-readable
 * failure diagnostics so AI context windows never overflow with compiler noise.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const suiteArgIdx = process.argv.indexOf('--suite');
const suite = suiteArgIdx >= 0 ? process.argv[suiteArgIdx + 1] : 'all';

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

function resolveAvailableSimulatorName() {
  if (process.env.IOS_SIM_NAME) return process.env.IOS_SIM_NAME;
  const simRes = spawnSync('xcrun', ['simctl', 'list', 'devices', 'available', '-j'], { encoding: 'utf8' });
  if (simRes.status === 0) {
    try {
      const parsed = JSON.parse(simRes.stdout);
      for (const runtime of Object.keys(parsed.devices || {})) {
        if (!runtime.includes('iOS')) continue;
        const iphones = (parsed.devices[runtime] || []).filter((d) => d.isAvailable && d.name.startsWith('iPhone'));
        const preferred = iphones.find((d) => d.name.includes('Pro')) || iphones[0];
        if (preferred) return preferred.name;
      }
    } catch {
      // fallback below
    }
  }
  return 'iPhone 18 Pro';
}

let allPassed = true;

if (suite === 'all' || suite === 'redlines') {
  allPassed = runStep('Contracts & Redline Gate', process.execPath, ['scripts/lint-redlines.mjs']) && allPassed;
}

if ((suite === 'all' || suite === 'bff') && fs.existsSync(path.join(ROOT, 'backend-bff/package.json'))) {
  const bffDir = path.join(ROOT, 'backend-bff');
  allPassed = runStep('BFF Biome Lint', 'pnpm', ['run', 'lint'], bffDir) && allPassed;
  allPassed = runStep('BFF TypeScript Strict Check', 'pnpm', ['run', 'typecheck'], bffDir) && allPassed;
  allPassed = runStep('BFF Vitest Suite', 'pnpm', ['test'], bffDir) && allPassed;
}

if ((suite === 'all' || suite === 'ai') && fs.existsSync(path.join(ROOT, 'backend-orchestrator/pyproject.toml'))) {
  const aiDir = path.join(ROOT, 'backend-orchestrator');
  allPassed = runStep('AI Orchestrator Ruff Check', 'uv', ['run', 'ruff', 'check', '.'], aiDir) && allPassed;
  allPassed = runStep('AI Orchestrator Mypy Strict', 'uv', ['run', 'mypy', '--strict', 'src', 'tests'], aiDir) && allPassed;
  allPassed = runStep('AI Orchestrator Pytest Suite', 'uv', ['run', 'pytest', '-q'], aiDir) && allPassed;
}

if ((suite === 'all' || suite === 'ios') && fs.existsSync(path.join(ROOT, 'ios/project.yml'))) {
  const iosDir = path.join(ROOT, 'ios');
  allPassed = runStep('iOS SwiftLint Strict', 'swiftlint', ['lint', '--strict', '--quiet'], iosDir) && allPassed;
  allPassed = runStep('iOS XcodeGen Project Sync', 'xcodegen', ['generate', '--quiet'], iosDir) && allPassed;
  const simName = resolveAvailableSimulatorName();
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

if (!allPassed) {
  process.exit(1);
}
