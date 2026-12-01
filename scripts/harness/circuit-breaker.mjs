#!/usr/bin/env node
/**
 * Deterministic Unattended Circuit Breaker (B-ORC-03).
 * Enforces hard stop caps externally so unattended loops cannot burn quota or oscillate:
 * - Same-error repetition cap
 * - Short-window oscillation (reverting back to a recent tree state)
 * - Non-test file blast-radius cap
 * - Wall-clock duration cap
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const DEFAULT_BREAKER_BUDGETS = Object.freeze({
  max_duration_min: 30,
  max_same_error_retries: 3,
  max_oscillation_window: 2,
  max_non_test_files: 15
});

export function normalizeErrorSignature(rawOutput) {
  const text = String(rawOutput ?? '').trim();
  if (!text) return null;
  const normalized = text
    .replace(/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?Z?\b/g, '<TS>')
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s|sec)\b/gi, '<DUR>')
    .replace(/\/(?:var\/folders|tmp|private\/var)\/[^\s:'"]+/g, '<TMP>')
    .replace(/0x[0-9a-f]+/gi, '<HEX>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(-1500);
  return crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16);
}

export function hashTreeState(diffOrTreeText) {
  return crypto.createHash('sha256').update(String(diffOrTreeText ?? ''), 'utf8').digest('hex').slice(0, 16);
}

export function createBreakerState(budgets = {}, nowMs = Date.now()) {
  const safePosInt = (val, fallback) =>
    Number.isSafeInteger(val) && val > 0 ? val : fallback;
  return {
    version: 1,
    started_at_ms: Number.isSafeInteger(nowMs) ? nowMs : Date.now(),
    attempts: 0,
    budgets: {
      max_duration_min: safePosInt(budgets.max_duration_min, DEFAULT_BREAKER_BUDGETS.max_duration_min),
      max_same_error_retries: safePosInt(
        budgets.max_same_error_retries,
        DEFAULT_BREAKER_BUDGETS.max_same_error_retries
      ),
      max_oscillation_window: safePosInt(
        budgets.max_oscillation_window,
        DEFAULT_BREAKER_BUDGETS.max_oscillation_window
      ),
      max_non_test_files: safePosInt(budgets.max_non_test_files, DEFAULT_BREAKER_BUDGETS.max_non_test_files)
    },
    last_error_sig: null,
    consecutive_same_error: 0,
    recent_tree_hashes: [],
    tripped: false,
    trip_code: null,
    trip_reason: null
  };
}

function trip(state, code, reason) {
  state.tripped = true;
  state.trip_code = code;
  state.trip_reason = reason;
  return { tripped: true, code, reason, state };
}

export function recordAttempt(
  state,
  { errorOutput = '', treeStateHash = null, nonTestFileCount = 0, nowMs = Date.now() } = {}
) {
  state.attempts += 1;
  const elapsedMs = nowMs - state.started_at_ms;
  const maxDurationMs = state.budgets.max_duration_min * 60_000;
  if (elapsedMs > maxDurationMs) {
    return trip(
      state,
      'CIRCUIT_BREAKER_TIMEOUT',
      `Elapsed ${Math.round(elapsedMs / 1000)}s exceeded budget (${state.budgets.max_duration_min} min)`
    );
  }

  if (Number.isSafeInteger(nonTestFileCount) && nonTestFileCount > state.budgets.max_non_test_files) {
    return trip(
      state,
      'CIRCUIT_BREAKER_BLAST_RADIUS',
      `Modified ${nonTestFileCount} non-test files, exceeding cap (${state.budgets.max_non_test_files})`
    );
  }

  if (treeStateHash) {
    const prevHash = state.recent_tree_hashes[state.recent_tree_hashes.length - 1] ?? null;
    const windowHashes = state.recent_tree_hashes.slice(-state.budgets.max_oscillation_window - 1);
    const earlierHashes = windowHashes.slice(0, -1);
    if (prevHash !== null && treeStateHash !== prevHash && earlierHashes.includes(treeStateHash)) {
      state.recent_tree_hashes.push(treeStateHash);
      return trip(
        state,
        'CIRCUIT_BREAKER_OSCILLATION',
        `Workspace state reverted to earlier tree hash ${treeStateHash} within ${state.budgets.max_oscillation_window} turns`
      );
    }
    state.recent_tree_hashes.push(treeStateHash);
    if (state.recent_tree_hashes.length > 10) {
      state.recent_tree_hashes = state.recent_tree_hashes.slice(-10);
    }
  }

  const errSig = normalizeErrorSignature(errorOutput);
  if (errSig) {
    if (errSig === state.last_error_sig) {
      state.consecutive_same_error += 1;
    } else {
      state.last_error_sig = errSig;
      state.consecutive_same_error = 1;
    }
    if (state.consecutive_same_error >= state.budgets.max_same_error_retries) {
      return trip(
        state,
        'CIRCUIT_BREAKER_SAME_ERROR',
        `Same error signature (${errSig}) persisted for ${state.consecutive_same_error} consecutive attempts`
      );
    }
  } else {
    state.last_error_sig = null;
    state.consecutive_same_error = 0;
  }

  return { tripped: false, code: null, reason: null, state };
}

export function loadBreakerState(statePath, budgets = {}) {
  if (fs.existsSync(statePath)) {
    return JSON.parse(fs.readFileSync(statePath, 'utf8'));
  }
  return createBreakerState(budgets);
}

export function saveBreakerState(statePath, state) {
  fs.mkdirSync(path.dirname(statePath), { recursive: true });
  fs.writeFileSync(statePath, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
}

function readFlag(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx < 0) return null;
  const val = argv[idx + 1];
  return val && !val.startsWith('--') ? val : null;
}

function main() {
  const argv = process.argv.slice(2);
  const statePath = readFlag(argv, '--state');
  if (!statePath) {
    console.error('Usage: node scripts/harness/circuit-breaker.mjs --state <path> [--error <text>] [--tree-hash <hash>] [--non-test-files <n>]');
    process.exit(1);
  }
  const state = loadBreakerState(path.resolve(statePath));
  const verdict = recordAttempt(state, {
    errorOutput: readFlag(argv, '--error') ?? '',
    treeStateHash: readFlag(argv, '--tree-hash'),
    nonTestFileCount: Number(readFlag(argv, '--non-test-files') ?? '0')
  });
  saveBreakerState(path.resolve(statePath), verdict.state);
  console.log(JSON.stringify(verdict, null, 2));
  process.exit(verdict.tripped ? 2 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
