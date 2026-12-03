import crypto from "node:crypto";
import {
  type ClientAuthOutcome,
  type RegionCode,
  type SendEmailCodeResponse,
  SendEmailCodeResponseSchema,
} from "@pcr/contracts";
import type { RedisClientPort } from "../../platform/redis/client.ts";
import {
  computeEmailHash,
  normalizeAndValidateEmail,
  type SessionAuthService,
} from "./session-auth.ts";
import { ClientGatewayError, isProductionEnv } from "./types.ts";

export const DEFAULT_EMAIL_CODE_TTL_SEC = 60;
export const DEFAULT_EMAIL_CODE_MAX_ATTEMPTS = 5;

export interface EmailCodeDeliveryPort {
  sendVerificationCode(input: {
    readonly email: string;
    readonly code: string;
    readonly regionCode: RegionCode;
    readonly ttlSec: number;
  }): Promise<void>;
}

interface StoredEmailCodeRecord {
  readonly code_sha256: string;
  readonly attempts: number;
  readonly issued_at_epoch_ms: number;
}

function sha256Hex(raw: string): string {
  return crypto.createHash("sha256").update(raw, "utf8").digest("hex");
}

function generateSixDigitCode(): string {
  const value = crypto.randomInt(0, 1_000_000);
  return String(value).padStart(6, "0");
}

function timingSafeHexMatch(expectedHex: string, actualHex: string): boolean {
  const expectedBuf = Buffer.from(expectedHex, "hex");
  const actualBuf = Buffer.from(actualHex, "hex");
  if (expectedBuf.byteLength === 0 || expectedBuf.byteLength !== actualBuf.byteLength) {
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function parseStoredEmailCode(raw: string | null): StoredEmailCodeRecord | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<StoredEmailCodeRecord>;
    if (
      typeof parsed.code_sha256 !== "string" ||
      typeof parsed.attempts !== "number" ||
      !Number.isSafeInteger(parsed.attempts) ||
      typeof parsed.issued_at_epoch_ms !== "number" ||
      !Number.isSafeInteger(parsed.issued_at_epoch_ms)
    ) {
      return null;
    }
    return {
      code_sha256: parsed.code_sha256,
      attempts: parsed.attempts,
      issued_at_epoch_ms: parsed.issued_at_epoch_ms,
    };
  } catch {
    return null;
  }
}

export interface EmailCodeServiceDeps {
  readonly redis: RedisClientPort;
  readonly sessionAuth: SessionAuthService;
  readonly emailCodeDelivery?: EmailCodeDeliveryPort;
  readonly ttlSec?: number;
  readonly maxAttempts?: number;
  readonly exposeCodeInDev?: boolean;
  readonly nowMs?: () => number;
}

export class EmailCodeService {
  readonly #redis: RedisClientPort;
  readonly #sessionAuth: SessionAuthService;
  readonly #delivery: EmailCodeDeliveryPort | undefined;
  readonly #ttlSec: number;
  readonly #maxAttempts: number;
  readonly #exposeCodeInDev: boolean;
  readonly #nowMs: () => number;

  constructor(deps: EmailCodeServiceDeps) {
    const ttlSec = deps.ttlSec ?? DEFAULT_EMAIL_CODE_TTL_SEC;
    const maxAttempts = deps.maxAttempts ?? DEFAULT_EMAIL_CODE_MAX_ATTEMPTS;
    if (!Number.isSafeInteger(ttlSec) || ttlSec <= 0) {
      throw new Error("INVALID_EMAIL_CODE_TTL_SEC");
    }
    if (!Number.isSafeInteger(maxAttempts) || maxAttempts <= 0) {
      throw new Error("INVALID_EMAIL_CODE_MAX_ATTEMPTS");
    }
    this.#redis = deps.redis;
    this.#sessionAuth = deps.sessionAuth;
    this.#delivery = deps.emailCodeDelivery;
    this.#ttlSec = ttlSec;
    this.#maxAttempts = maxAttempts;
    this.#exposeCodeInDev = deps.exposeCodeInDev ?? false;
    this.#nowMs = deps.nowMs ?? (() => Date.now());
  }

  async sendCode(rawEmail: string, homeRegion: RegionCode): Promise<SendEmailCodeResponse> {
    if (homeRegion !== this.#sessionAuth.regionCode) {
      throw new ClientGatewayError(
        403,
        "REGION_MISMATCH",
        `Requested region ${homeRegion} does not match deployed region ${this.#sessionAuth.regionCode}`,
      );
    }
    const normalizedEmail = normalizeAndValidateEmail(rawEmail);
    const prod = isProductionEnv();
    const canExposePreview = !prod && this.#exposeCodeInDev;
    if (this.#delivery === undefined && !canExposePreview) {
      throw new ClientGatewayError(
        503,
        "SERVICE_UNAVAILABLE",
        "Email verification delivery is not configured",
      );
    }

    const redisKey = this.#buildRedisKey(normalizedEmail);
    const existing = await this.#redis.get(redisKey);
    if (existing !== null) {
      throw new ClientGatewayError(
        429,
        "AUTH_RATE_LIMITED",
        "Verification code was recently sent; please wait before retrying",
      );
    }

    const code = generateSixDigitCode();
    const issuedAtEpochMs = this.#nowMs();
    const record: StoredEmailCodeRecord = {
      code_sha256: sha256Hex(code),
      attempts: 0,
      issued_at_epoch_ms: issuedAtEpochMs,
    };
    const ttlMs = this.#ttlSec * 1000;
    const claimed = await this.#redis.set(redisKey, JSON.stringify(record), {
      nx: true,
      pxMs: ttlMs,
    });
    if (!claimed) {
      throw new ClientGatewayError(
        429,
        "AUTH_RATE_LIMITED",
        "Verification code was recently sent; please wait before retrying",
      );
    }

    if (this.#delivery !== undefined) {
      try {
        await this.#delivery.sendVerificationCode({
          email: normalizedEmail,
          code,
          regionCode: homeRegion,
          ttlSec: this.#ttlSec,
        });
      } catch {
        await this.#redis.del(redisKey);
        throw new ClientGatewayError(
          503,
          "SERVICE_UNAVAILABLE",
          "Failed to deliver verification code",
        );
      }
    }

    return SendEmailCodeResponseSchema.parse({
      resend_cooldown_sec: this.#ttlSec,
      issued_at_epoch_ms: issuedAtEpochMs,
      ...(canExposePreview ? { dev_preview_code: code } : {}),
    });
  }

  async verifyCode(
    rawEmail: string,
    rawCode: string,
    homeRegion: RegionCode,
  ): Promise<ClientAuthOutcome> {
    if (homeRegion !== this.#sessionAuth.regionCode) {
      throw new ClientGatewayError(
        403,
        "REGION_MISMATCH",
        `Requested region ${homeRegion} does not match deployed region ${this.#sessionAuth.regionCode}`,
      );
    }
    const normalizedEmail = normalizeAndValidateEmail(rawEmail);
    const trimmedCode = rawCode.trim();
    const redisKey = this.#buildRedisKey(normalizedEmail);
    const stored = parseStoredEmailCode(await this.#redis.get(redisKey));
    if (stored === null) {
      throw new ClientGatewayError(
        400,
        "EMAIL_CODE_EXPIRED",
        "Verification code expired or missing",
      );
    }

    const candidateHash = sha256Hex(trimmedCode);
    if (!timingSafeHexMatch(stored.code_sha256, candidateHash)) {
      await this.#recordFailedAttempt(redisKey, stored);
    }

    await this.#redis.del(redisKey);
    const user = await this.#sessionAuth.findOrCreateUserByEmail(normalizedEmail, homeRegion);
    return this.#sessionAuth.issueSessionForUser(user);
  }

  async #recordFailedAttempt(redisKey: string, stored: StoredEmailCodeRecord): Promise<never> {
    const nextAttempts = stored.attempts + 1;
    if (nextAttempts >= this.#maxAttempts) {
      await this.#redis.del(redisKey);
      throw new ClientGatewayError(
        429,
        "AUTH_RATE_LIMITED",
        "Verification code exceeded maximum attempts and was invalidated",
      );
    }
    const elapsedMs = Math.max(0, this.#nowMs() - stored.issued_at_epoch_ms);
    const remainingMs = Math.max(1_000, this.#ttlSec * 1000 - elapsedMs);
    await this.#redis.set(redisKey, JSON.stringify({ ...stored, attempts: nextAttempts }), {
      pxMs: remainingMs,
    });
    throw new ClientGatewayError(400, "INVALID_EMAIL_CODE", "Verification code is invalid");
  }

  #buildRedisKey(normalizedEmail: string): string {
    const emailHash = computeEmailHash(normalizedEmail, this.#sessionAuth.emailHashPepper);
    return `email_code:${this.#sessionAuth.regionCode}:${emailHash}`;
  }
}
