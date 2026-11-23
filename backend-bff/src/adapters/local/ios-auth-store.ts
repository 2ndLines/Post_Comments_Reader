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

const SIMPLE_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const SendEmailCodeRequestSchema = z
  .object({
    email: z.string().trim().min(1).max(160),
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

export const AppleSignInRequestSchema = z
  .object({
    identity_token: z.string().trim().min(1).max(8192),
    authorization_code: z.string().trim().min(1).max(2048),
    display_name: z.string().trim().min(1).max(80).optional(),
    home_region: RegionCodeSchema.optional(),
  })
  .strict();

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

function makeAuthError(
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

export class EmailCodeChallengeStore {
  private readonly challengesByEmail = new Map<string, StoredEmailChallenge>();
  private readonly requestTimestampsByEmail = new Map<string, number[]>();

  public issueChallenge(params: {
    readonly email: string;
    readonly nowEpochMs: number;
    readonly traceId: string;
    readonly exposeDevCode: boolean;
  }): Result<EmailCodeIssueOutcome, BffError> {
    const email = normalizeAndValidateEmail(params.email);
    if (!email) {
      return makeAuthError(400, "INVALID_EMAIL", "Email format is invalid.", params.traceId);
    }

    const existing = this.challengesByEmail.get(email);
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
    const recentTimestamps = (this.requestTimestampsByEmail.get(email) ?? []).filter(
      (tsMs) => tsMs > windowStartMs,
    );
    if (recentTimestamps.length >= EMAIL_CODE_MAX_REQUESTS_PER_WINDOW) {
      this.requestTimestampsByEmail.set(email, recentTimestamps);
      return makeAuthError(
        429,
        "TOO_MANY_REQUESTS",
        "Verification code request rate limit exceeded.",
        params.traceId,
      );
    }

    const code = String(crypto.randomInt(100_000, 1_000_000));
    const issuedAtMs = params.nowEpochMs;
    const expiresAtMs = issuedAtMs + EMAIL_CODE_TTL_SEC * 1000;

    this.challengesByEmail.set(email, {
      codeHashHex: sha256HexSync(`${email}:${code}`),
      issuedAtEpochMs: issuedAtMs,
      expiresAtEpochMs: expiresAtMs,
      attempts: 0,
    });
    recentTimestamps.push(issuedAtMs);
    this.requestTimestampsByEmail.set(email, recentTimestamps);

    return {
      ok: true,
      value: {
        resend_cooldown_sec: EMAIL_CODE_RESEND_COOLDOWN_SEC,
        issued_at_epoch_ms: issuedAtMs,
        expires_in_sec: EMAIL_CODE_TTL_SEC,
        ...(params.exposeDevCode ? { dev_preview_code: code } : {}),
      },
    };
  }

  public verifyAndConsume(params: {
    readonly email: string;
    readonly code: string;
    readonly nowEpochMs: number;
    readonly traceId: string;
  }): Result<{ readonly email: string }, BffError> {
    const email = normalizeAndValidateEmail(params.email);
    if (!email) {
      return makeAuthError(400, "INVALID_EMAIL", "Email format is invalid.", params.traceId);
    }

    const trimmedCode = params.code.trim();
    if (!/^\d{6}$/.test(trimmedCode)) {
      return makeAuthError(
        400,
        "INVALID_EMAIL_CODE",
        "Verification code must be 6 digits.",
        params.traceId,
      );
    }

    const challenge = this.challengesByEmail.get(email);
    if (!challenge) {
      return makeAuthError(
        410,
        "EMAIL_CODE_EXPIRED",
        "Verification code is missing or has expired.",
        params.traceId,
      );
    }
    if (params.nowEpochMs >= challenge.expiresAtEpochMs) {
      this.challengesByEmail.delete(email);
      return makeAuthError(
        410,
        "EMAIL_CODE_EXPIRED",
        "Verification code has expired.",
        params.traceId,
      );
    }

    const candidateHash = sha256HexSync(`${email}:${trimmedCode}`);
    if (!timingSafeHexEquals(candidateHash, challenge.codeHashHex)) {
      challenge.attempts += 1;
      if (challenge.attempts >= EMAIL_CODE_MAX_VERIFY_ATTEMPTS) {
        this.challengesByEmail.delete(email);
        return makeAuthError(
          429,
          "TOO_MANY_REQUESTS",
          "Too many incorrect verification attempts.",
          params.traceId,
        );
      }
      return makeAuthError(
        401,
        "INVALID_EMAIL_CODE",
        "Verification code is incorrect.",
        params.traceId,
      );
    }

    this.challengesByEmail.delete(email);
    return { ok: true, value: { email } };
  }
}

function decodeBase64UrlJsonObject(segment: string): Record<string, unknown> | null {
  if (segment.length === 0) {
    return null;
  }
  const normalized = segment.replace(/-/g, "+").replace(/_/g, "/");
  const padding = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  try {
    const parsed = JSON.parse(
      Buffer.from(`${normalized}${padding}`, "base64").toString("utf8"),
    ) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function extractJwtSegments(rawToken: string): readonly [string, string, string] | null {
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
