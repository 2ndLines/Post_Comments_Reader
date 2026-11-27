#!/usr/bin/env node
/**
 * Short-Lived Host-Only Referee Unlock Token Manager.
 * Enables hot mid-session referee authorization (`make unlock-referee TTL_MIN=10`) without
 * editing `.agents/hooks.json` or restarting the conversation, while strictly preventing
 * non-interactive AI agent subprocesses from minting tokens.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_TOKEN_PATH = path.join(ROOT, '.agents/.referee_unlock_token.json');
const DEFAULT_SECRET_PATH = path.join(os.homedir(), '.pcr_referee_hmac_key');
const MAX_TTL_MIN = 30;
const DEFAULT_TTL_MIN = 10;

function readFlag(argv, flag) {
  const idx = argv.indexOf(flag);
  if (idx < 0) return null;
  const val = argv[idx + 1];
  if (!val || val.startsWith('--')) {
    throw new Error(`Missing value for ${flag}`);
  }
  return val.trim();
}

function ensureHostSecret(secretPath) {
  if (fs.existsSync(secretPath)) {
    const existing = fs.readFileSync(secretPath, 'utf8').trim();
    if (existing.length >= 64) {
      return existing;
    }
  }
  const generated = crypto.randomBytes(32).toString('hex');
  fs.mkdirSync(path.dirname(secretPath), { recursive: true });
  fs.writeFileSync(secretPath, `${generated}\n`, { mode: 0o600 });
  return generated;
}

function computeTokenMac(secretHex, payload) {
  const canonical = `${payload.version}|${payload.issued_at_epoch_ms}|${payload.expires_at_epoch_ms}|${payload.nonce_hex}`;
  return crypto.createHmac('sha256', Buffer.from(secretHex, 'hex')).update(canonical, 'utf8').digest('hex');
}

export function issueRefereeUnlockToken({
  ttlMin = DEFAULT_TTL_MIN,
  tokenPath = DEFAULT_TOKEN_PATH,
  secretPath = DEFAULT_SECRET_PATH,
  nowMs = Date.now(),
  isInteractiveTty = Boolean(process.stdin.isTTY && process.stdout.isTTY)
} = {}) {
  const resolvedTokenPath = path.resolve(tokenPath);
  const resolvedDefaultPath = path.resolve(DEFAULT_TOKEN_PATH);

  if (!isInteractiveTty) {
    const inSystemTmp = resolvedTokenPath.startsWith(fs.realpathSync(os.tmpdir())) || resolvedTokenPath.startsWith(os.tmpdir());
    const allowIsolatedTest =
      process.env.PCR_REFEREE_TOKEN_UNIT_TEST === '1' &&
      resolvedTokenPath !== resolvedDefaultPath &&
      inSystemTmp;
    if (!allowIsolatedTest) {
      throw new Error(
        'Refusing to mint referee unlock token from non-interactive process; run `make unlock-referee` directly in a host terminal.'
      );
    }
  }

  if (!Number.isFinite(ttlMin) || ttlMin <= 0 || ttlMin > MAX_TTL_MIN) {
    throw new Error(`Invalid TTL_MIN "${ttlMin}". Expected a positive number <= ${MAX_TTL_MIN}.`);
  }

  const secretHex = ensureHostSecret(secretPath);
  const issuedAtMs = Math.trunc(nowMs);
  const expiresAtMs = issuedAtMs + Math.trunc(ttlMin * 60_000);
  const nonceHex = crypto.randomBytes(16).toString('hex');
  const basePayload = {
    version: 1,
    issued_at_epoch_ms: issuedAtMs,
    expires_at_epoch_ms: expiresAtMs,
    nonce_hex: nonceHex
  };
  const record = {
    ...basePayload,
    hmac_sha256: computeTokenMac(secretHex, basePayload)
  };

  fs.mkdirSync(path.dirname(resolvedTokenPath), { recursive: true });
  fs.writeFileSync(resolvedTokenPath, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 });
  return record;
}

function isWellFormedTokenRecord(raw) {
  if (!raw || typeof raw !== 'object' || raw.version !== 1) return false;
  if (!Number.isSafeInteger(raw.issued_at_epoch_ms) || !Number.isSafeInteger(raw.expires_at_epoch_ms)) {
    return false;
  }
  return (
    typeof raw.nonce_hex === 'string' &&
    /^[0-9a-f]{32}$/.test(raw.nonce_hex) &&
    typeof raw.hmac_sha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(raw.hmac_sha256)
  );
}

function tryRemoveFile(filePath) {
  try {
    fs.unlinkSync(filePath);
  } catch {
    // ignore cleanup race
  }
}

export function verifyRefereeUnlockToken({
  tokenPath = DEFAULT_TOKEN_PATH,
  secretPath = DEFAULT_SECRET_PATH,
  nowMs = Date.now()
} = {}) {
  const resolvedTokenPath = path.resolve(tokenPath);
  if (!fs.existsSync(resolvedTokenPath) || !fs.existsSync(secretPath)) {
    return { valid: false, reason: 'TOKEN_OR_KEY_MISSING' };
  }

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(resolvedTokenPath, 'utf8'));
  } catch {
    return { valid: false, reason: 'PARSE_ERROR' };
  }

  if (!isWellFormedTokenRecord(raw)) {
    return { valid: false, reason: 'MALFORMED_TOKEN' };
  }

  const issued = raw.issued_at_epoch_ms;
  const expires = raw.expires_at_epoch_ms;
  if (expires <= issued || expires - issued > MAX_TTL_MIN * 60_000) {
    return { valid: false, reason: 'TTL_OUT_OF_BOUNDS' };
  }
  if (nowMs < issued || nowMs > expires) {
    tryRemoveFile(resolvedTokenPath);
    return { valid: false, reason: 'TOKEN_EXPIRED' };
  }

  const secretHex = fs.readFileSync(secretPath, 'utf8').trim();
  const expectedMac = computeTokenMac(secretHex, raw);
  const isMatch = crypto.timingSafeEqual(Buffer.from(expectedMac, 'hex'), Buffer.from(raw.hmac_sha256, 'hex'));
  return isMatch ? { valid: true, expiresAtEpochMs: expires } : { valid: false, reason: 'BAD_SIGNATURE' };
}

export function revokeRefereeUnlockToken({ tokenPath = DEFAULT_TOKEN_PATH } = {}) {
  const resolvedTokenPath = path.resolve(tokenPath);
  if (fs.existsSync(resolvedTokenPath)) {
    fs.unlinkSync(resolvedTokenPath);
    return true;
  }
  return false;
}

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  try {
    const argv = process.argv.slice(2);
    const subcmd = argv[0] ?? 'verify';
    const tokenPath = readFlag(argv, '--token-file') ?? DEFAULT_TOKEN_PATH;
    const secretPath = readFlag(argv, '--secret-file') ?? DEFAULT_SECRET_PATH;

    if (subcmd === 'issue') {
      const ttlRaw = readFlag(argv, '--ttl-min');
      const ttlMin = ttlRaw !== null ? Number(ttlRaw) : DEFAULT_TTL_MIN;
      const rec = issueRefereeUnlockToken({ ttlMin, tokenPath, secretPath });
      console.log(
        `[Referee Unlocked] Valid until ${new Date(rec.expires_at_epoch_ms).toISOString()} (${ttlMin} min). Run "make lock-referee" when finished.`
      );
    } else if (subcmd === 'revoke') {
      const removed = revokeRefereeUnlockToken({ tokenPath });
      console.log(removed ? '[Referee Locked] Token revoked.' : '[Referee Locked] Already locked.');
    } else if (subcmd === 'verify') {
      const nowRaw = readFlag(argv, '--now-ms');
      const nowMs = nowRaw !== null ? Number(nowRaw) : Date.now();
      const verdict = verifyRefereeUnlockToken({ tokenPath, secretPath, nowMs });
      if (!verdict.valid) {
        console.error(`[REFEREE_LOCKED] ${verdict.reason}`);
        process.exit(1);
      }
      console.log(`[REFEREE_UNLOCKED] expires_at_epoch_ms=${verdict.expiresAtEpochMs}`);
    } else {
      throw new Error(`Unknown command "${subcmd}". Expected issue | verify | revoke.`);
    }
  } catch (err) {
    console.error(`[REFEREE_TOKEN_ERROR] ${err.message}`);
    process.exit(1);
  }
}
