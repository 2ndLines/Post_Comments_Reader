/**
 * Gate telemetry: appends one JSON line per gate result / guard denial so the Harness can be
 * assessed from data (hit rate, false positives, cost) instead of impressions.
 *
 * Records only structural fields (gate name, status, duration, exit code, upper-case reason codes).
 * It never records command lines, file contents, post/comment text, URLs or secrets.
 *
 *   PCR_GATE_LOG_DIR      output dir (default <repo>/.agents/harness/logs, git-ignored), file gates-YYYY-MM.jsonl
 *   PCR_GATE_TELEMETRY=0  disable
 *
 * Telemetry must never change a gate's outcome: every failure here is swallowed.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const REASON_CODE = /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g;
const MAX_REASON_CODES = 10;
let cachedHead;

export function extractReasonCodes(text) {
  const codes = new Set(String(text ?? '').match(REASON_CODE) ?? []);
  return [...codes].slice(0, MAX_REASON_CODES);
}

function gitHead(cwd) {
  if (cachedHead !== undefined) return cachedHead;
  const res = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd, encoding: 'utf8' });
  cachedHead = res.status === 0 ? res.stdout.trim() : null;
  return cachedHead;
}

export function telemetryFile(env = process.env, now = new Date()) {
  const dir = env.PCR_GATE_LOG_DIR || path.join(REPO_ROOT, '.agents/harness/logs');
  return path.join(dir, `gates-${now.toISOString().slice(0, 7)}.jsonl`);
}

/**
 * @param {{source: string, gate: string, status: string, duration_ms?: number, exit?: number|null,
 *          reason_codes?: string[], [key: string]: unknown}} event
 */
export function recordGateEvent(event, { env = process.env, now = new Date(), cwd = process.cwd() } = {}) {
  if (env.PCR_GATE_TELEMETRY === '0') return false;
  try {
    const file = telemetryFile(env, now);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const line = { ts: now.toISOString(), head: gitHead(cwd), worktree: fs.existsSync(path.join(cwd, '.git')) && fs.statSync(path.join(cwd, '.git')).isFile(), ...event };
    fs.appendFileSync(file, `${JSON.stringify(line)}\n`);
    return true;
  } catch {
    return false;
  }
}
