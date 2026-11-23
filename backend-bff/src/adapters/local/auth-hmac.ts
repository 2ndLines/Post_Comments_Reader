import {
  type BffError,
  type RegionCode,
  type Result,
  type SubscriptionTier,
  SubscriptionTierSchema,
} from "../../domain/contracts";
import { computeAccountScopeHash } from "../../domain/metering";
import { bytesToHex, hexToBytes } from "../../domain/sha256";
import type {
  AuthTokenPort,
  AuthenticatedPrincipal,
  DeviceAttestPort,
  PayloadHmacPort,
} from "../../ports";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export const DEFAULT_REGION_AUTH_SECRETS: Record<RegionCode, string> = {
  "CN-Region": "pcr_cn_region_issuer_secret_v26_isolated",
  "Global-Region": "pcr_global_region_issuer_secret_v26_isolated",
};

export const DEFAULT_REGION_HMAC_SECRETS: Record<RegionCode, string> = {
  "CN-Region": "pcr_cn_payload_hmac_secret_v26",
  "Global-Region": "pcr_global_payload_hmac_secret_v26",
};

interface AuthTokenClaims {
  readonly sub: string;
  readonly home_region: RegionCode;
  readonly tier: SubscriptionTier;
  readonly exp_sec: number;
}

function toBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) {
    binary += String.fromCharCode(b);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(input: string): Uint8Array | null {
  try {
    const padded = input.replace(/-/g, "+").replace(/_/g, "/");
    const padLen = (4 - (padded.length % 4)) % 4;
    const binary = atob(padded + "=".repeat(padLen));
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export async function signHmacSha256Hex(secret: string, message: string): Promise<string> {
  const key = await importHmacKey(secret);
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return bytesToHex(new Uint8Array(sig));
}

export async function verifyHmacSha256Hex(
  key: CryptoKey,
  message: string,
  expectedHex: string,
): Promise<boolean> {
  const sigBytes = hexToBytes(expectedHex);
  if (!sigBytes || sigBytes.byteLength !== 32) {
    return false;
  }
  return crypto.subtle.verify("HMAC", key, toArrayBuffer(sigBytes), encoder.encode(message));
}

export function buildCanonicalPayloadString(params: {
  readonly method: string;
  readonly path: string;
  readonly regionCode: RegionCode;
  readonly timestampSec: number;
  readonly nonce: string;
  readonly rawBodyText: string;
}): string {
  return [
    params.method.toUpperCase(),
    params.path,
    params.regionCode,
    String(params.timestampSec),
    params.nonce,
    params.rawBodyText,
  ].join("\n");
}

export async function signTestAuthToken(params: {
  readonly userId: string;
  readonly homeRegion: RegionCode;
  readonly subscriptionTier: SubscriptionTier;
  readonly expSec?: number;
  readonly secret?: string;
}): Promise<string> {
  const claims: AuthTokenClaims = {
    sub: params.userId,
    home_region: params.homeRegion,
    tier: params.subscriptionTier,
    exp_sec: params.expSec ?? Math.floor(Date.now() / 1000) + 86_400 * 365,
  };
  const payloadB64 = toBase64Url(encoder.encode(JSON.stringify(claims)));
  const secret = params.secret ?? DEFAULT_REGION_AUTH_SECRETS[params.homeRegion];
  const sigHex = await signHmacSha256Hex(secret, payloadB64);
  return `${payloadB64}.${sigHex}`;
}

export async function computePayloadHmacHex(params: {
  readonly method: string;
  readonly path: string;
  readonly regionCode: RegionCode;
  readonly timestampSec: number;
  readonly nonce: string;
  readonly rawBodyText: string;
  readonly secret?: string;
}): Promise<string> {
  const canonical = buildCanonicalPayloadString(params);
  const secret = params.secret ?? DEFAULT_REGION_HMAC_SECRETS[params.regionCode];
  return signHmacSha256Hex(secret, canonical);
}

export interface SignedOrchestrateHeaders extends Record<string, string> {
  readonly "Content-Type": string;
  readonly Authorization: string;
  readonly "X-Trace-ID": string;
  readonly "X-Region-Code": string;
  readonly "X-Timestamp": string;
  readonly "X-Nonce": string;
  readonly "X-Device-Attest": string;
  readonly "X-Payload-HMAC": string;
}

export async function createSignedOrchestrateHeaders(params: {
  readonly method: string;
  readonly path: string;
  readonly regionCode: RegionCode;
  readonly bodyText: string;
  readonly userId: string;
  readonly homeRegion: RegionCode;
  readonly subscriptionTier: SubscriptionTier;
  readonly timestampSec?: number;
  readonly nonce?: string;
  readonly traceId?: string;
  readonly deviceAttest?: string;
  readonly authSecret?: string;
  readonly hmacSecret?: string;
}): Promise<SignedOrchestrateHeaders> {
  const timestampSec = params.timestampSec ?? Math.floor(Date.now() / 1000);
  const nonceBytes = new Uint8Array(12);
  crypto.getRandomValues(nonceBytes);
  const nonce = params.nonce ?? `nonce_${bytesToHex(nonceBytes)}`;
  const traceBytes = new Uint8Array(8);
  crypto.getRandomValues(traceBytes);
  const traceId = params.traceId ?? `trc_${bytesToHex(traceBytes)}`;
  const deviceAttest = params.deviceAttest ?? "attest_ios_secure_enclave_v26";

  const token = await signTestAuthToken({
    userId: params.userId,
    homeRegion: params.homeRegion,
    subscriptionTier: params.subscriptionTier,
    ...(params.authSecret ? { secret: params.authSecret } : {}),
  });

  const hmacHex = await computePayloadHmacHex({
    method: params.method,
    path: params.path,
    regionCode: params.regionCode,
    timestampSec,
    nonce,
    rawBodyText: params.bodyText,
    ...(params.hmacSecret ? { secret: params.hmacSecret } : {}),
  });

  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${token}`,
    "X-Trace-ID": traceId,
    "X-Region-Code": params.regionCode,
    "X-Timestamp": String(timestampSec),
    "X-Nonce": nonce,
    "X-Device-Attest": deviceAttest,
    "X-Payload-HMAC": hmacHex,
  };
}

export class LocalAuthTokenAdapter implements AuthTokenPort {
  private readonly keyPromiseByRegion: Record<RegionCode, Promise<CryptoKey>>;

  constructor(secrets: Record<RegionCode, string> = DEFAULT_REGION_AUTH_SECRETS) {
    this.keyPromiseByRegion = {
      "CN-Region": importHmacKey(secrets["CN-Region"]),
      "Global-Region": importHmacKey(secrets["Global-Region"]),
    };
  }

  public async verifyBearerToken(
    authorizationHeader: string | undefined,
    expectedRegion: RegionCode,
    traceId: string,
    nowEpochMs: number,
    mismatchErrorCode = "HOME_REGION_MISMATCH",
  ): Promise<Result<AuthenticatedPrincipal, BffError>> {
    const verified = await this.verifyTokenCryptographically(
      authorizationHeader,
      traceId,
      nowEpochMs,
    );
    if (!verified.ok) {
      return verified;
    }

    if (verified.value.homeRegion !== expectedRegion) {
      return this.authErr(
        403,
        mismatchErrorCode,
        "Account home_region does not match this regional gateway.",
        traceId,
      );
    }

    return verified;
  }

  public async verifyBearerTokenDynamic(params: {
    readonly authorizationHeader: string | undefined;
    readonly regionHeader: string | undefined;
    readonly traceId: string;
    readonly nowEpochMs: number;
  }): Promise<Result<AuthenticatedPrincipal, BffError>> {
    const verified = await this.verifyTokenCryptographically(
      params.authorizationHeader,
      params.traceId,
      params.nowEpochMs,
    );
    if (!verified.ok) {
      return verified;
    }
    const trimmedRegion = (params.regionHeader ?? "").trim();
    if (trimmedRegion.length > 0 && trimmedRegion !== verified.value.homeRegion) {
      return this.authErr(
        403,
        "REGION_TOKEN_MISMATCH",
        "Account home_region does not match X-Region-Code header.",
        params.traceId,
      );
    }
    return verified;
  }

  private async verifyTokenCryptographically(
    authorizationHeader: string | undefined,
    traceId: string,
    nowEpochMs: number,
  ): Promise<Result<AuthenticatedPrincipal, BffError>> {
    if (!authorizationHeader || !authorizationHeader.startsWith("Bearer ")) {
      return this.authErr(401, "INVALID_AUTH_TOKEN", "Missing Bearer token.", traceId);
    }

    const rawToken = authorizationHeader.slice("Bearer ".length).trim();
    const dotIdx = rawToken.indexOf(".");
    if (dotIdx <= 0) {
      return this.authErr(401, "INVALID_AUTH_TOKEN", "Malformed Bearer token.", traceId);
    }

    const payloadB64 = rawToken.slice(0, dotIdx);
    const sigHex = rawToken.slice(dotIdx + 1);
    const claims = this.parseClaims(payloadB64);
    if (!claims) {
      return this.authErr(401, "INVALID_AUTH_TOKEN", "Invalid token claims.", traceId);
    }

    const key = await this.keyPromiseByRegion[claims.home_region];
    const sigValid = await verifyHmacSha256Hex(key, payloadB64, sigHex);
    if (!sigValid) {
      return this.authErr(401, "INVALID_AUTH_TOKEN", "Invalid token signature.", traceId);
    }

    if (claims.exp_sec * 1000 <= nowEpochMs) {
      return this.authErr(401, "AUTH_TOKEN_EXPIRED", "Access token has expired.", traceId);
    }

    return {
      ok: true,
      value: {
        userId: claims.sub,
        accountScopeHash: computeAccountScopeHash(claims.sub),
        homeRegion: claims.home_region,
        subscriptionTier: claims.tier,
      },
    };
  }

  private parseClaims(payloadB64: string): AuthTokenClaims | null {
    const rawBytes = fromBase64Url(payloadB64);
    if (!rawBytes) {
      return null;
    }
    try {
      const obj = JSON.parse(decoder.decode(rawBytes)) as Record<string, unknown>;
      if (typeof obj.sub !== "string" || obj.sub.length === 0) {
        return null;
      }
      if (obj.home_region !== "CN-Region" && obj.home_region !== "Global-Region") {
        return null;
      }
      const tierParsed = SubscriptionTierSchema.safeParse(obj.tier);
      if (!tierParsed.success || typeof obj.exp_sec !== "number") {
        return null;
      }
      return {
        sub: obj.sub,
        home_region: obj.home_region,
        tier: tierParsed.data,
        exp_sec: obj.exp_sec,
      };
    } catch {
      return null;
    }
  }

  private authErr(
    status: BffError["status"],
    errorCode: string,
    message: string,
    traceId: string,
  ): Result<never, BffError> {
    return {
      ok: false,
      error: { status, error_code: errorCode, message, trace_id: traceId },
    };
  }
}

export class LocalDeviceAttestAdapter implements DeviceAttestPort {
  public async verifyAttestation(
    attestHeader: string | undefined,
    traceId: string,
  ): Promise<Result<true, BffError>> {
    const trimmed = (attestHeader ?? "").trim();
    if (trimmed.length < 8) {
      return {
        ok: false,
        error: {
          status: 401,
          error_code: "INVALID_DEVICE_ATTEST",
          message: "Missing or invalid X-Device-Attest header.",
          trace_id: traceId,
        },
      };
    }
    return { ok: true, value: true };
  }
}

export class WebCryptoPayloadHmacAdapter implements PayloadHmacPort {
  private readonly keyPromiseByRegion: Record<RegionCode, Promise<CryptoKey>>;

  constructor(
    private readonly nowEpochMs: () => number,
    private readonly maxSkewSec = 300,
    secrets: Record<RegionCode, string> = DEFAULT_REGION_HMAC_SECRETS,
  ) {
    this.keyPromiseByRegion = {
      "CN-Region": importHmacKey(secrets["CN-Region"]),
      "Global-Region": importHmacKey(secrets["Global-Region"]),
    };
  }

  public async verifyPayloadHmac(params: {
    readonly method: string;
    readonly path: string;
    readonly regionCode: RegionCode;
    readonly timestampSecHeader: string | undefined;
    readonly nonceHeader: string | undefined;
    readonly hmacHeader: string | undefined;
    readonly rawBodyText: string;
    readonly traceId: string;
  }): Promise<Result<{ readonly timestampSec: number; readonly nonce: string }, BffError>> {
    const tsRaw = (params.timestampSecHeader ?? "").trim();
    if (!/^\d+$/.test(tsRaw)) {
      return this.hmacErr(
        400,
        "INVALID_TIMESTAMP",
        "X-Timestamp must be an integer.",
        params.traceId,
      );
    }
    const timestampSec = Number.parseInt(tsRaw, 10);
    const nowSec = Math.floor(this.nowEpochMs() / 1000);
    if (Math.abs(nowSec - timestampSec) > this.maxSkewSec) {
      return this.hmacErr(
        401,
        "TIMESTAMP_EXPIRED",
        "Request timestamp outside allowed window.",
        params.traceId,
      );
    }

    const nonce = (params.nonceHeader ?? "").trim();
    if (nonce.length < 16 || nonce.length > 64) {
      return this.hmacErr(
        400,
        "INVALID_NONCE",
        "X-Nonce length must be 16..64 chars.",
        params.traceId,
      );
    }

    const hmacHex = (params.hmacHeader ?? "").trim();
    if (!/^[0-9a-f]{64}$/.test(hmacHex)) {
      return this.hmacErr(
        401,
        "INVALID_PAYLOAD_HMAC",
        "X-Payload-HMAC format invalid.",
        params.traceId,
      );
    }

    const canonical = buildCanonicalPayloadString({
      method: params.method,
      path: params.path,
      regionCode: params.regionCode,
      timestampSec,
      nonce,
      rawBodyText: params.rawBodyText,
    });
    const key = await this.keyPromiseByRegion[params.regionCode];
    const valid = await verifyHmacSha256Hex(key, canonical, hmacHex);
    if (!valid) {
      return this.hmacErr(
        401,
        "INVALID_PAYLOAD_HMAC",
        "X-Payload-HMAC signature mismatch.",
        params.traceId,
      );
    }

    return { ok: true, value: { timestampSec, nonce } };
  }

  private hmacErr(
    status: BffError["status"],
    errorCode: string,
    message: string,
    traceId: string,
  ): Result<never, BffError> {
    return {
      ok: false,
      error: { status, error_code: errorCode, message, trace_id: traceId },
    };
  }
}
