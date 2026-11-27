#!/usr/bin/env node
/**
 * Contract-Server-Consumer Route Alignment & Real-Process Smoke Gate.
 * Verifies:
 * 1. OpenAPI + dual Swift generated contracts are in sync (`pnpm contracts:check`)
 * 2. BFF / Admin server routes, iOS Swift literal bans, Admin Web literal bans,
 *    and real-process BFF E2E smoke tests pass
 * 3. Testbench Runner routes and Testbench Web calls align with TESTBENCH_API_ROUTES
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function runStep(label, cmd, args) {
  const start = Date.now();
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, FORCE_COLOR: '0' },
  });
  const ms = Date.now() - start;
  if (res.status !== 0) {
    console.error(`[FAIL] ${label} (${ms}ms, exit=${res.status})`);
    process.exit(res.status ?? 1);
  }
  console.log(`[PASS] ${label} (${ms}ms)`);
}

runStep('Contracts Sync Check', 'pnpm', ['contracts:check']);
runStep('Server & Consumer Route Alignment + Real-Process Smoke', 'pnpm', [
  '--filter',
  '@pcr/server',
  'test',
  'tests/api-route-alignment.test.ts',
  'tests/e2e/bff-real-process.smoke.test.ts',
]);
runStep('Testbench Runner & Web Route Alignment', 'pnpm', [
  '--filter',
  '@pcr/testbench-runner',
  'test',
  'tests/api-route-alignment.test.ts',
]);
