import crypto from "node:crypto";
import { z } from "zod";
import {
  type BffError,
  type RegionCode,
  RegionCodeSchema,
  type Result,
} from "../../domain/contracts";
import { sha256HexSync } from "../../domain/sha256";

export const EMAIL_CODE_RESEND_COOLDOWN_SEC = 120;
export const EMAIL_CODE_TTL_SEC = 300;
export const EMAIL_CODE_RATE_WINDOW_SEC = 900;
export const EMAIL_CODE_MAX_REQUESTS_PER_WINDOW = 5;
export const EMAIL_CODE_MAX_VERIFY_ATTEMPTS = 5;

export const PHONE_CODE_RESEND_COOLDOWN_SEC = EMAIL_CODE_RESEND_COOLDOWN_SEC;
export const PHONE_CODE_TTL_SEC = EMAIL_CODE_TTL_SEC;

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const E164_PHONE_RE = /^\+[1-9]\d{6,14}$/;
const CN_LOCAL_MOBILE_RE = /^1[3-9]\d{9}$/;

export const SendEmailCodeRequestSchema = z
  .object({
    email: z.string().trim().min(1).max(160),
    locale: z.string().trim().min(2).max(16).optional(),
    home_region: RegionCodeSchema.optional(),
  })
  .strict();

export const VerifyEmailCodeRequestSchema = z
  .object({
    email: z.string().trim().min(1).max(160),
    code: z.string().trim().min(1).max(16),
    home_region: RegionCodeSchema.optional(),
  })
  .strict();

export const SendPhoneCodeRequestSchema = z
  .object({
    phone: z.string().trim().min(1).max(32),
    locale: z.string().trim().min(2).max(16).optional(),
    home_region: RegionCodeSchema.optional(),
  })
  .strict();

export const VerifyPhoneCodeRequestSchema = z
  .object({
    phone: z.string().trim().min(1).max(32),
    code: z.string().trim().min(1).max(16),
    home_region: RegionCodeSchema.optional(),
  })
  .strict();

export const AppleSignInRequestSchema = z
  .object({
    identity_token: z.string().trim().min(1).max(8192),
    authorization_code: z.string().trim().min(1).max(2048),
    nonce: z.string().trim().min(1).max(256).optional(),
    display_name: z.string().trim().min(1).max(80).optional(),
    home_region: RegionCodeSchema.optional(),
  })
  .strict();

export const GoogleSignInRequestSchema = z
  .object({
    id_token: z.string().trim().min(1).max(8192),
    nonce: z.string().trim().min(1).max(256).optional(),
    display_name: z.string().trim().min(1).max(80).optional(),
    home_region: RegionCodeSchema.optional(),
  })
  .strict();

export const XSignInRequestSchema = z
  .object({
    authorization_code: z.string().trim().min(1).max(2048),
    code_verifier: z.string().trim().min(16).max(256),
    redirect_uri: z.string().trim().url().max(512),
    display_name: z.string().trim().min(1).max(80).optional(),
    home_region: RegionCodeSchema.optional(),
  })
  .strict();

export type AuthIdentityProvider = "apple" | "google" | "x" | "wechat" | "phone";

export interface RegionalAuthBootstrapConfig {
  readonly region_code: RegionCode;
  readonly auth_providers: readonly string[];
  readonly allow_region_switch: boolean;
  readonly email_code_resend_cooldown_sec?: number;
  readonly email_code_ttl_sec?: number;
  readonly phone_code_resend_cooldown_sec?: number;
  readonly phone_code_ttl_sec?: number;
}

export function resolveRegionalAuthBootstrapConfig(
  regionCode: RegionCode,
): RegionalAuthBootstrapConfig {
  if (regionCode === "CN-Region") {
    return {
      region_code: "CN-Region",
      auth_providers: ["apple", "wechat", "phone_code"],
      phone_code_resend_cooldown_sec: EMAIL_CODE_RESEND_COOLDOWN_SEC,
      phone_code_ttl_sec: EMAIL_CODE_TTL_SEC,
      allow_region_switch: false,
    };
  }
  return {
    region_code: "Global-Region",
    auth_providers: ["apple", "google", "x", "email_code"],
    email_code_resend_cooldown_sec: EMAIL_CODE_RESEND_COOLDOWN_SEC,
    email_code_ttl_sec: EMAIL_CODE_TTL_SEC,
    allow_region_switch: false,
  };
}

export interface EmailCodeIssueOutcome {
  readonly resend_cooldown_sec: number;
  readonly issued_at_epoch_ms: number;
  readonly expires_in_sec: number;
  readonly dev_preview_code?: string;
}

export interface ParsedAppleIdentity {
  readonly appleSubHash: string;
  readonly email?: string;
}

interface StoredEmailChallenge {
  readonly codeHashHex: string;
  readonly issuedAtEpochMs: number;
  readonly expiresAtEpochMs: number;
  attempts: number;
}

export function makeAuthError(
  status: BffError["status"],
  errorCode: string,
  message: string,
  traceId: string,
): Result<never, BffError> {
  return {
    ok: false,
    error: {
      status,
      error_code: errorCode,
      message,
      trace_id: traceId,
    },
  };
}

export function normalizeAndValidateEmail(rawEmail: string): string | null {
  const normalized = rawEmail.trim().toLowerCase();
  if (normalized.length === 0 || normalized.length > 160 || !SIMPLE_EMAIL_RE.test(normalized)) {
    return null;
  }
  return normalized;
}

export function normalizeAndValidatePhone(rawPhone: string): string | null {
  const compact = rawPhone.replace(/[\s()-]/g, "").trim();
  if (CN_LOCAL_MOBILE_RE.test(compact)) {
    return `+86${compact}`;
  }
  if (!E164_PHONE_RE.test(compact)) {
    return null;
  }
  return compact;
}

function timingSafeHexEquals(aHex: string, bHex: string): boolean {
  if (aHex.length !== bHex.length || aHex.length === 0) {
    return false;
  }
  const aBuf = Buffer.from(aHex, "hex");
  const bBuf = Buffer.from(bHex, "hex");
  if (aBuf.byteLength !== bBuf.byteLength || aBuf.byteLength === 0) {
    return false;
  }
  return crypto.timingSafeEqual(aBuf, bBuf);
}

interface OtpStorePolicy {
  readonly normalizeDestination: (raw: string) => string | null;
  readonly invalidDestinationCode: string;
  readonly invalidDestinationMessage: string;
  readonly invalidCodeErrorCode: string;
  readonly expiredCodeErrorCode: string;
}

export interface IssuedOtpForDelivery {
  readonly destination: string;
  readonly code: string;
  readonly outcome: Omit<EmailCodeIssueOutcome, "dev_preview_code">;
}

class BaseOtpChallengeStore {
  private readonly challengesByDest = new Map<string, StoredEmailChallenge>();
  private readonly requestTimestampsByDest = new Map<string, number[]>();

  constructor(private readonly policy: OtpStorePolicy) {}

  public issueForDelivery(params: {
    readonly destination: string;
    readonly nowEpochMs: number;
    readonly traceId: string;
  }): Result<IssuedOtpForDelivery, BffError> {
    const dest = this.policy.normalizeDestination(params.destination);
    if (!dest) {
      return makeAuthError(
        400,
        this.policy.invalidDestinationCode,
        this.policy.invalidDestinationMessage,
        params.traceId,
      );
    }
    const existing = this.challengesByDest.get(dest);
    const cooldownMs = EMAIL_CODE_RESEND_COOLDOWN_SEC * 1000;
    if (existing && params.nowEpochMs - existing.issuedAtEpochMs < cooldownMs) {
      return makeAuthError(
        429,
        "TOO_MANY_REQUESTS",
        "Verification code requested too frequently; wait for cooldown.",
        params.traceId,
      );
    }
    const windowStartMs = params.nowEpochMs - EMAIL_CODE_RATE_WINDOW_SEC * 1000;
    const recentTimestamps = (this.requestTimestampsByDest.get(dest) ?? []).filter(
      (tsMs) => tsMs > windowStartMs,
    );
    if (recentTimestamps.length >= EMAIL_CODE_MAX_REQUESTS_PER_WINDOW) {
      this.requestTimestampsByDest.set(dest, recentTimestamps);
      return makeAuthError(
        429,
        "TOO_MANY_REQUESTS",
        "Verification code request rate limit exceeded.",
        params.traceId,
      );
    }

    const code = String(crypto.randomInt(100_000, 1_000_000));
    const issuedAtMs = params.nowEpochMs;
    this.challengesByDest.set(dest, {
      codeHashHex: sha256HexSync(`${dest}:${code}`),
      issuedAtEpochMs: issuedAtMs,
      expiresAtEpochMs: issuedAtMs + EMAIL_CODE_TTL_SEC * 1000,
      attempts: 0,
    });
    recentTimestamps.push(issuedAtMs);
    this.requestTimestampsByDest.set(dest, recentTimestamps);

    return {
      ok: true,
      value: {
        destination: dest,
        code,
        outcome: {
          resend_cooldown_sec: EMAIL_CODE_RESEND_COOLDOWN_SEC,
          issued_at_epoch_ms: issuedAtMs,
          expires_in_sec: EMAIL_CODE_TTL_SEC,
        },
      },
    };
  }

  public rollbackIssuedChallenge(destination: string, issuedAtEpochMs: number): void {
    const dest = this.policy.normalizeDestination(destination);
    if (!dest) {
      return;
    }
    const current = this.challengesByDest.get(dest);
    if (current && current.issuedAtEpochMs === issuedAtEpochMs) {
      this.challengesByDest.delete(dest);
    }
    const timestamps = this.requestTimestampsByDest.get(dest);
    if (timestamps) {
      this.requestTimestampsByDest.set(
        dest,
        timestamps.filter((ts) => ts !== issuedAtEpochMs),
      );
    }
  }

  public verifyAndConsume(params: {
    readonly destination: string;
    readonly code: string;
    readonly nowEpochMs: number;
    readonly traceId: string;
  }): Result<{ readonly destination: string }, BffError> {
    const dest = this.policy.normalizeDestination(params.destination);
    if (!dest) {
      return makeAuthError(
        400,
        this.policy.invalidDestinationCode,
        this.policy.invalidDestinationMessage,
        params.traceId,
      );
    }
    const trimmedCode = params.code.trim();
    if (!/^\d{6}$/.test(trimmedCode)) {
      return makeAuthError(
        400,
        this.policy.invalidCodeErrorCode,
        "Verification code must be 6 digits.",
        params.traceId,
      );
    }
    const challenge = this.challengesByDest.get(dest);
    if (!challenge || params.nowEpochMs >= challenge.expiresAtEpochMs) {
      this.challengesByDest.delete(dest);
      return makeAuthError(
        410,
        this.policy.expiredCodeErrorCode,
        "Verification code is missing or has expired.",
        params.traceId,
      );
    }
    const candidateHash = sha256HexSync(`${dest}:${trimmedCode}`);
    if (!timingSafeHexEquals(candidateHash, challenge.codeHashHex)) {
      return this.recordFailedAttempt(dest, challenge, params.traceId);
    }
    this.challengesByDest.delete(dest);
    return { ok: true, value: { destination: dest } };
  }

  private recordFailedAttempt(
    dest: string,
    challenge: StoredEmailChallenge,
    traceId: string,
  ): Result<never, BffError> {
    challenge.attempts += 1;
    if (challenge.attempts >= EMAIL_CODE_MAX_VERIFY_ATTEMPTS) {
      this.challengesByDest.delete(dest);
      return makeAuthError(
        429,
        "TOO_MANY_REQUESTS",
        "Too many incorrect verification attempts.",
        traceId,
      );
    }
    return makeAuthError(
      401,
      this.policy.invalidCodeErrorCode,
      "Verification code is incorrect.",
      traceId,
    );
  }
}

export class EmailCodeChallengeStore {
  private readonly inner = new BaseOtpChallengeStore({
    normalizeDestination: normalizeAndValidateEmail,
    invalidDestinationCode: "INVALID_EMAIL",
    invalidDestinationMessage: "Email format is invalid.",
    invalidCodeErrorCode: "INVALID_EMAIL_CODE",
    expiredCodeErrorCode: "EMAIL_CODE_EXPIRED",
  });

  public issueForDelivery(params: {
    readonly email: string;
    readonly nowEpochMs: number;
    readonly traceId: string;
  }): Result<IssuedOtpForDelivery, BffError> {
    return this.inner.issueForDelivery({
      destination: params.email,
      nowEpochMs: params.nowEpochMs,
      traceId: params.traceId,
    });
  }

  public rollbackChallenge(email: string, issuedAtEpochMs: number): void {
    this.inner.rollbackIssuedChallenge(email, issuedAtEpochMs);
  }

  public issueChallenge(params: {
    readonly email: string;
    readonly nowEpochMs: number;
    readonly traceId: string;
    readonly exposeDevCode: boolean;
  }): Result<EmailCodeIssueOutcome, BffError> {
    const res = this.issueForDelivery({
      email: params.email,
      nowEpochMs: params.nowEpochMs,
      traceId: params.traceId,
    });
    if (!res.ok) {
      return res;
    }
    return {
      ok: true,
      value: {
        ...res.value.outcome,
        ...(params.exposeDevCode ? { dev_preview_code: res.value.code } : {}),
      },
    };
  }

  public verifyAndConsume(params: {
    readonly email: string;
    readonly code: string;
    readonly nowEpochMs: number;
    readonly traceId: string;
  }): Result<{ readonly email: string }, BffError> {
    const res = this.inner.verifyAndConsume({
      destination: params.email,
      code: params.code,
      nowEpochMs: params.nowEpochMs,
      traceId: params.traceId,
    });
    if (!res.ok) {
      return res;
    }
    return { ok: true, value: { email: res.value.destination } };
  }
}

export class PhoneCodeChallengeStore {
  private readonly inner = new BaseOtpChallengeStore({
    normalizeDestination: normalizeAndValidatePhone,
    invalidDestinationCode: "INVALID_PHONE",
    invalidDestinationMessage: "Phone number format is invalid.",
    invalidCodeErrorCode: "INVALID_PHONE_CODE",
    expiredCodeErrorCode: "PHONE_CODE_EXPIRED",
  });

  public issueForDelivery(params: {
    readonly phone: string;
    readonly nowEpochMs: number;
    readonly traceId: string;
  }): Result<IssuedOtpForDelivery, BffError> {
    return this.inner.issueForDelivery({
      destination: params.phone,
      nowEpochMs: params.nowEpochMs,
      traceId: params.traceId,
    });
  }

  public rollbackChallenge(phone: string, issuedAtEpochMs: number): void {
    this.inner.rollbackIssuedChallenge(phone, issuedAtEpochMs);
  }

  public verifyAndConsume(params: {
    readonly phone: string;
    readonly code: string;
    readonly nowEpochMs: number;
    readonly traceId: string;
  }): Result<{ readonly phone: string }, BffError> {
    const res = this.inner.verifyAndConsume({
      destination: params.phone,
      code: params.code,
      nowEpochMs: params.nowEpochMs,
      traceId: params.traceId,
    });
    if (!res.ok) {
      return res;
    }
    return { ok: true, value: { phone: res.value.destination } };
  }
}

export function decodeBase64UrlBytes(segment: string): Uint8Array | null {
  if (segment.length === 0) {
    return null;
  }
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const padding = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  try {
    const buf = Buffer.from(`${normalized}${padding}`, "base64");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  } catch {
    return null;
  }
}

export function decodeBase64UrlJsonObject(segment: string): Record<string, unknown> | null {
  const bytes = decodeBase64UrlBytes(segment);
  if (!bytes) {
    return null;
  }
  try {
    const parsed = JSON.parse(Buffer.from(bytes).toString("utf8")) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function extractJwtSegments(rawToken: string): readonly [string, string, string] | null {
  const trimmed = rawToken.trim();
  const directParts = trimmed.split(".");
  if (directParts.length === 3 && directParts[0] && directParts[1] && directParts[2]) {
    return [directParts[0], directParts[1], directParts[2]];
  }
  try {
    const decodedUtf8 = Buffer.from(trimmed, "base64").toString("utf8").trim();
    const decodedParts = decodedUtf8.split(".");
    if (decodedParts.length === 3 && decodedParts[0] && decodedParts[1] && decodedParts[2]) {
      return [decodedParts[0], decodedParts[1], decodedParts[2]];
    }
  } catch {
    return null;
  }
  return null;
}

export function parseAppleIdentityToken(params: {
  readonly identityToken: string;
  readonly nowEpochMs: number;
  readonly traceId: string;
}): Result<ParsedAppleIdentity, BffError> {
  const segments = extractJwtSegments(params.identityToken);
  if (!segments) {
    return makeAuthError(
      401,
      "AUTH_REJECTED",
      "Invalid or malformed Apple identity token.",
      params.traceId,
    );
  }
  const headerObj = decodeBase64UrlJsonObject(segments[0]);
  const payloadObj = decodeBase64UrlJsonObject(segments[1]);
  if (!headerObj || !payloadObj || typeof payloadObj.sub !== "string") {
    return makeAuthError(
      401,
      "AUTH_REJECTED",
      "Invalid Apple identity token claims.",
      params.traceId,
    );
  }

  const trimmedSub = payloadObj.sub.trim();
  if (trimmedSub.length === 0) {
    return makeAuthError(
      401,
      "AUTH_REJECTED",
      "Invalid Apple identity subject claim.",
      params.traceId,
    );
  }

  if (payloadObj.exp !== undefined) {
    if (
      typeof payloadObj.exp !== "number" ||
      !Number.isFinite(payloadObj.exp) ||
      payloadObj.exp * 1000 <= params.nowEpochMs
    ) {
      return makeAuthError(
        401,
        "AUTH_REJECTED",
        "Apple identity token has expired.",
        params.traceId,
      );
    }
  }

  const verifiedEmail =
    typeof payloadObj.email === "string" ? normalizeAndValidateEmail(payloadObj.email) : null;
  return {
    ok: true,
    value: {
      appleSubHash: sha256HexSync(`apple:${trimmedSub}`),
      ...(verifiedEmail ? { email: verifiedEmail } : {}),
    },
  };
}

export type IosSignInHomeRegionDefault = RegionCode;
