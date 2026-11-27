import crypto from "node:crypto";
import { argon2idAsync } from "@noble/hashes/argon2";

export const RECOVERY_CODE_COUNT = 10;
const RECOVERY_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 unambiguous chars (5 bits/char)
const RECOVERY_CODE_CHARS = 16;
const SALT_LENGTH_BYTES = 16;
const HASH_LENGTH_BYTES = 32;

export interface Argon2idCostParams {
  readonly memoryKiB: number;
  readonly iterations: number;
  readonly parallelism: number;
}

export const PRODUCTION_ARGON2ID_PARAMS: Argon2idCostParams = {
  memoryKiB: 65_536,
  iterations: 3,
  parallelism: 1,
};

export interface StoredRecoveryCodeRecord {
  readonly codeId: string;
  readonly adminId: string;
  readonly phcHash: string;
  readonly createdAtEpochMs: number;
  consumedAtEpochMs: number | null;
}

export interface RecoveryCodeHashMetadata {
  readonly codeId: string;
  readonly phcHash: string;
  readonly createdAtEpochMs: number;
  readonly consumedAtEpochMs: number | null;
}

export interface IssuedRecoveryCodesResult {
  readonly adminId: string;
  readonly codes: readonly string[];
  readonly issuedAtEpochMs: number;
}

export interface RecoveryCodeConsumeResult {
  readonly verified: boolean;
  readonly codeId: string | null;
  readonly remainingCount: number;
}

export interface RecoveryCodeServiceOptions {
  readonly argon2Params?: Argon2idCostParams;
  readonly nowMs?: () => number;
}

interface ParsedPhcArgon2id {
  readonly memoryKiB: number;
  readonly iterations: number;
  readonly parallelism: number;
  readonly saltBytes: Buffer;
  readonly hashBytes: Buffer;
}

function validateArgon2Params(params: Argon2idCostParams): Argon2idCostParams {
  if (
    !Number.isInteger(params.memoryKiB) ||
    params.memoryKiB < 1024 ||
    !Number.isInteger(params.iterations) ||
    params.iterations < 1 ||
    !Number.isInteger(params.parallelism) ||
    params.parallelism < 1
  ) {
    throw new RangeError("INVALID_ARGON2ID_PARAMS: require memoryKiB>=1024, iterations>=1, p>=1");
  }
  return params;
}

function normalizeRecoveryCodeInput(rawCode: string): string {
  return rawCode
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

function generateFormattedRecoveryCode(): string {
  const entropy = crypto.randomBytes(RECOVERY_CODE_CHARS);
  let raw = "";
  for (let idx = 0; idx < RECOVERY_CODE_CHARS; idx += 1) {
    const byteVal = entropy[idx] ?? 0;
    raw += RECOVERY_ALPHABET[byteVal & 0x1f] ?? "A";
  }
  return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

function encodeBase64NoPad(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64").replace(/=+$/g, "");
}

function decodeBase64NoPad(encoded: string): Buffer {
  const padLen = (4 - (encoded.length % 4)) % 4;
  return Buffer.from(`${encoded}${"=".repeat(padLen)}`, "base64");
}

function parseArgon2idPhc(phcHash: string): ParsedPhcArgon2id | null {
  const parts = phcHash.split("$");
  if (parts.length !== 6 || parts[1] !== "argon2id" || parts[2] !== "v=19") {
    return null;
  }
  const paramStr = parts[3] ?? "";
  const match = /^m=(\d+),t=(\d+),p=(\d+)$/.exec(paramStr);
  if (!match) {
    return null;
  }
  const memoryKiB = Number.parseInt(match[1] ?? "0", 10);
  const iterations = Number.parseInt(match[2] ?? "0", 10);
  const parallelism = Number.parseInt(match[3] ?? "0", 10);
  const saltBytes = decodeBase64NoPad(parts[4] ?? "");
  const hashBytes = decodeBase64NoPad(parts[5] ?? "");
  if (
    memoryKiB < 1024 ||
    iterations < 1 ||
    parallelism < 1 ||
    saltBytes.byteLength < 8 ||
    hashBytes.byteLength < 16
  ) {
    return null;
  }
  return { memoryKiB, iterations, parallelism, saltBytes, hashBytes };
}

export async function hashRecoveryCodeArgon2id(
  rawCode: string,
  params: Argon2idCostParams = PRODUCTION_ARGON2ID_PARAMS,
): Promise<string> {
  const validParams = validateArgon2Params(params);
  const normalized = normalizeRecoveryCodeInput(rawCode);
  const saltBytes = crypto.randomBytes(SALT_LENGTH_BYTES);
  const derived = await argon2idAsync(Buffer.from(normalized, "utf8"), saltBytes, {
    m: validParams.memoryKiB,
    t: validParams.iterations,
    p: validParams.parallelism,
    dkLen: HASH_LENGTH_BYTES,
  });
  return `$argon2id$v=19$m=${validParams.memoryKiB},t=${validParams.iterations},p=${validParams.parallelism}$${encodeBase64NoPad(saltBytes)}$${encodeBase64NoPad(derived)}`;
}

export async function verifyRecoveryCodeArgon2id(
  rawCode: string,
  phcHash: string,
): Promise<boolean> {
  const parsed = parseArgon2idPhc(phcHash);
  if (parsed === null) {
    return false;
  }
  const normalized = normalizeRecoveryCodeInput(rawCode);
  if (normalized.length < 8) {
    return false;
  }
  const derived = await argon2idAsync(Buffer.from(normalized, "utf8"), parsed.saltBytes, {
    m: parsed.memoryKiB,
    t: parsed.iterations,
    p: parsed.parallelism,
    dkLen: parsed.hashBytes.byteLength,
  });
  const derivedBuf = Buffer.from(derived);
  if (derivedBuf.byteLength !== parsed.hashBytes.byteLength) {
    return false;
  }
  return crypto.timingSafeEqual(derivedBuf, parsed.hashBytes);
}

/**
 * Manages 10 single-use offline Argon2id-hashed recovery codes per admin.
 * Strictly bound to Passkey re-enrollment — NEVER issues operational sessions.
 */
export class RecoveryCodeService {
  readonly #argon2Params: Argon2idCostParams;
  readonly #nowMs: () => number;
  readonly #codesByAdminId = new Map<string, StoredRecoveryCodeRecord[]>();

  constructor(options: RecoveryCodeServiceOptions = {}) {
    this.#argon2Params = validateArgon2Params(options.argon2Params ?? PRODUCTION_ARGON2ID_PARAMS);
    this.#nowMs = options.nowMs ?? (() => Date.now());
  }

  async generateRecoveryCodesForAdmin(adminId: string): Promise<IssuedRecoveryCodesResult> {
    const issuedAtEpochMs = this.#nowMs();
    const plaintextCodes: string[] = [];
    const storedRecords: StoredRecoveryCodeRecord[] = [];

    for (let idx = 0; idx < RECOVERY_CODE_COUNT; idx += 1) {
      const code = generateFormattedRecoveryCode();
      const phcHash = await hashRecoveryCodeArgon2id(code, this.#argon2Params);
      plaintextCodes.push(code);
      storedRecords.push({
        codeId: `rc_${crypto.randomUUID().replaceAll("-", "").slice(0, 16)}`,
        adminId,
        phcHash,
        createdAtEpochMs: issuedAtEpochMs,
        consumedAtEpochMs: null,
      });
    }

    this.#codesByAdminId.set(adminId, storedRecords);
    return { adminId, codes: plaintextCodes, issuedAtEpochMs };
  }

  listStoredHashMetadata(adminId: string): readonly RecoveryCodeHashMetadata[] {
    const rows = this.#codesByAdminId.get(adminId) ?? [];
    return rows.map((row) => ({
      codeId: row.codeId,
      phcHash: row.phcHash,
      createdAtEpochMs: row.createdAtEpochMs,
      consumedAtEpochMs: row.consumedAtEpochMs,
    }));
  }

  countRemainingCodes(adminId: string): number {
    const rows = this.#codesByAdminId.get(adminId) ?? [];
    return rows.filter((row) => row.consumedAtEpochMs === null).length;
  }

  async verifyAndBurnRecoveryCode(
    adminId: string,
    candidateCode: string,
  ): Promise<RecoveryCodeConsumeResult> {
    const rows = this.#codesByAdminId.get(adminId) ?? [];
    const unconsumed = rows.filter((row) => row.consumedAtEpochMs === null);
    let matchedRecord: StoredRecoveryCodeRecord | null = null;

    // Evaluate every unconsumed code to avoid leaking match index via timing.
    for (const row of unconsumed) {
      const matches = await verifyRecoveryCodeArgon2id(candidateCode, row.phcHash);
      if (matches && matchedRecord === null) {
        matchedRecord = row;
      }
    }

    if (matchedRecord === null || matchedRecord.consumedAtEpochMs !== null) {
      return { verified: false, codeId: null, remainingCount: this.countRemainingCodes(adminId) };
    }

    matchedRecord.consumedAtEpochMs = this.#nowMs();
    return {
      verified: true,
      codeId: matchedRecord.codeId,
      remainingCount: this.countRemainingCodes(adminId),
    };
  }
}
