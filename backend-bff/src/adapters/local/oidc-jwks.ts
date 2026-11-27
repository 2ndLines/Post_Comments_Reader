import type { BffError, Result } from "../../domain/contracts";
import { sha256HexSync } from "../../domain/sha256";
import {
  decodeBase64UrlBytes,
  decodeBase64UrlJsonObject,
  extractJwtSegments,
  makeAuthError,
  normalizeAndValidateEmail,
} from "./ios-auth-store";

export interface OidcAuthRuntimeConfig {
  readonly enforceOidcSignature: boolean;
  readonly appleJwksUrl: string;
  readonly appleAudiences: readonly string[];
  readonly googleJwksUrl: string;
  readonly googleAudiences: readonly string[];
  readonly xTokenUrl: string;
  readonly xUserInfoUrl: string;
  readonly xClientId: string;
  readonly xClientSecret?: string;
  readonly jwksCacheTtlMs: number;
}

export interface VerifiedOidcIdentity {
  readonly providerSubHash: string;
  readonly email?: string;
  readonly emailVerified: boolean;
  readonly displayName?: string;
}

export interface VerifiedXIdentity {
  readonly providerSubHash: string;
  readonly displayName?: string;
}

interface JsonWebKeyEntry {
  readonly kid?: unknown;
  readonly kty?: unknown;
  readonly n?: unknown;
  readonly e?: unknown;
  readonly alg?: unknown;
  readonly use?: unknown;
}

interface CachedJwksBucket {
  readonly keysByKid: Map<string, JsonWebKey>;
  readonly expiresAtEpochMs: number;
}

function parseAudiencesCsv(rawValue: string | undefined): readonly string[] {
  if (!rawValue) {
    return [];
  }
  return rawValue
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

function isProductionNodeEnv(env: Record<string, string | undefined>): boolean {
  return (env.NODE_ENV?.trim().toLowerCase() ?? "") === "production";
}

function resolveEnforceOidcSignature(
  overrides: Partial<OidcAuthRuntimeConfig> | undefined,
  env: Record<string, string | undefined>,
): boolean {
  if (isProductionNodeEnv(env)) {
    return true;
  }
  if (overrides?.enforceOidcSignature !== undefined) {
    return overrides.enforceOidcSignature;
  }
  const raw = env.PCR_OIDC_JWKS_VERIFY?.trim().toLowerCase();
  return raw === "1" || raw === "true";
}

export function resolveOidcAuthRuntimeConfig(
  overrides?: Partial<OidcAuthRuntimeConfig>,
  env: Record<string, string | undefined> = process.env,
): OidcAuthRuntimeConfig {
  const xClientSecret = overrides?.xClientSecret ?? env.PCR_X_CLIENT_SECRET;
  return {
    enforceOidcSignature: resolveEnforceOidcSignature(overrides, env),
    appleJwksUrl: overrides?.appleJwksUrl ?? "https://appleid.apple.com/auth/keys",
    appleAudiences: overrides?.appleAudiences ?? parseAudiencesCsv(env.PCR_APPLE_AUDIENCES),
    googleJwksUrl: overrides?.googleJwksUrl ?? "https://www.googleapis.com/oauth2/v3/certs",
    googleAudiences: overrides?.googleAudiences ?? parseAudiencesCsv(env.PCR_GOOGLE_AUDIENCES),
    xTokenUrl: overrides?.xTokenUrl ?? "https://api.x.com/2/oauth2/token",
    xUserInfoUrl: overrides?.xUserInfoUrl ?? "https://api.x.com/2/users/me",
    xClientId: overrides?.xClientId ?? (env.PCR_X_CLIENT_ID?.trim() || "pcr-ios-global-local"),
    ...(xClientSecret ? { xClientSecret } : {}),
    jwksCacheTtlMs: overrides?.jwksCacheTtlMs ?? 3_600_000,
  };
}

function matchesExpectedAudience(rawAud: unknown, expectedAudiences: readonly string[]): boolean {
  if (typeof rawAud === "string") {
    return expectedAudiences.includes(rawAud);
  }
  if (Array.isArray(rawAud)) {
    return rawAud.some((item) => typeof item === "string" && expectedAudiences.includes(item));
  }
  return false;
}

function validateExpiryClaim(
  payload: Record<string, unknown>,
  enforceSignature: boolean,
  nowEpochMs: number,
  traceId: string,
): Result<true, BffError> {
  const rawExp = payload.exp;
  if (enforceSignature && typeof rawExp !== "number") {
    return makeAuthError(401, "AUTH_REJECTED", "Missing identity token expiry.", traceId);
  }
  if (rawExp === undefined) {
    return { ok: true, value: true };
  }
  if (typeof rawExp !== "number" || !Number.isFinite(rawExp) || rawExp * 1000 <= nowEpochMs) {
    return makeAuthError(401, "AUTH_REJECTED", "Identity token has expired.", traceId);
  }
  return { ok: true, value: true };
}

function validateIssuerAndAudienceClaims(params: {
  readonly payload: Record<string, unknown>;
  readonly expectedIssuers: readonly string[];
  readonly expectedAudiences: readonly string[];
  readonly enforceSignature: boolean;
  readonly traceId: string;
}): Result<true, BffError> {
  if (!params.enforceSignature) {
    return { ok: true, value: true };
  }
  const iss = params.payload.iss;
  if (typeof iss !== "string" || !params.expectedIssuers.includes(iss)) {
    return makeAuthError(401, "AUTH_REJECTED", "Identity token issuer mismatch.", params.traceId);
  }
  if (
    params.expectedAudiences.length === 0 ||
    !matchesExpectedAudience(params.payload.aud, params.expectedAudiences)
  ) {
    return makeAuthError(401, "AUTH_REJECTED", "Identity token audience mismatch.", params.traceId);
  }
  return { ok: true, value: true };
}

function validateNonceClaim(
  payload: Record<string, unknown>,
  expectedNonce: string | undefined,
  traceId: string,
): Result<true, BffError> {
  const trimmed = expectedNonce?.trim();
  if (!trimmed) {
    return { ok: true, value: true };
  }
  const tokenNonce = payload.nonce;
  if (tokenNonce !== trimmed && tokenNonce !== sha256HexSync(trimmed)) {
    return makeAuthError(401, "AUTH_REJECTED", "Identity token nonce mismatch.", traceId);
  }
  return { ok: true, value: true };
}

function validateOidcStandardClaims(params: {
  readonly provider: "apple" | "google";
  readonly payload: Record<string, unknown>;
  readonly expectedIssuers: readonly string[];
  readonly expectedAudiences: readonly string[];
  readonly expectedNonce?: string;
  readonly enforceSignature: boolean;
  readonly nowEpochMs: number;
  readonly traceId: string;
}): Result<string, BffError> {
  const rawSub = typeof params.payload.sub === "string" ? params.payload.sub.trim() : "";
  if (rawSub.length === 0) {
    return makeAuthError(401, "AUTH_REJECTED", "Missing identity subject claim.", params.traceId);
  }
  const expRes = validateExpiryClaim(
    params.payload,
    params.enforceSignature,
    params.nowEpochMs,
    params.traceId,
  );
  if (!expRes.ok) {
    return expRes;
  }
  const issAudRes = validateIssuerAndAudienceClaims(params);
  if (!issAudRes.ok) {
    return issAudRes;
  }
  const nonceRes = validateNonceClaim(params.payload, params.expectedNonce, params.traceId);
  if (!nonceRes.ok) {
    return nonceRes;
  }
  return { ok: true, value: rawSub };
}

function buildVerifiedOidcIdentity(
  provider: "apple" | "google",
  sub: string,
  payload: Record<string, unknown>,
): VerifiedOidcIdentity {
  const email = typeof payload.email === "string" ? normalizeAndValidateEmail(payload.email) : null;
  const emailVerified = payload.email_verified === true || payload.email_verified === "true";
  const rawName = typeof payload.name === "string" ? payload.name.trim() : "";
  const displayName = rawName.length > 0 ? rawName.slice(0, 80) : undefined;
  return {
    providerSubHash: sha256HexSync(`${provider}:${sub}`),
    ...(email ? { email } : {}),
    emailVerified,
    ...(displayName ? { displayName } : {}),
  };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return copy.buffer;
}

export class OidcJwksVerifier {
  private readonly cacheByUrl = new Map<string, CachedJwksBucket>();

  constructor(
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly cacheTtlMs: number = 3_600_000,
  ) {}

  private async fetchJwksKeys(
    jwksUrl: string,
    nowEpochMs: number,
  ): Promise<Map<string, JsonWebKey>> {
    const resp = await this.fetchImpl(jwksUrl, {
      method: "GET",
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(5_000),
    });
    if (!resp.ok) {
      throw new Error(`JWKS HTTP ${resp.status}`);
    }
    const rawJson = (await resp.json()) as { keys?: unknown };
    if (!Array.isArray(rawJson.keys)) {
      throw new Error("Invalid JWKS payload");
    }
    const keysByKid = new Map<string, JsonWebKey>();
    for (const rawKey of rawJson.keys) {
      const entry = rawKey as JsonWebKeyEntry;
      if (
        typeof entry?.kid === "string" &&
        entry.kty === "RSA" &&
        typeof entry.n === "string" &&
        typeof entry.e === "string"
      ) {
        keysByKid.set(entry.kid, entry as JsonWebKey);
      }
    }
    this.cacheByUrl.set(jwksUrl, {
      keysByKid,
      expiresAtEpochMs: nowEpochMs + this.cacheTtlMs,
    });
    return keysByKid;
  }

  private async resolveJwkByKid(
    jwksUrl: string,
    kid: string,
    nowEpochMs: number,
  ): Promise<JsonWebKey | null> {
    const cached = this.cacheByUrl.get(jwksUrl);
    if (cached && cached.expiresAtEpochMs > nowEpochMs) {
      const hit = cached.keysByKid.get(kid);
      if (hit) {
        return hit;
      }
    }
    try {
      const fresh = await this.fetchJwksKeys(jwksUrl, nowEpochMs);
      return fresh.get(kid) ?? null;
    } catch {
      return null;
    }
  }

  private async verifyRs256Signature(params: {
    readonly jwksUrl: string;
    readonly header: Record<string, unknown>;
    readonly signingInput: string;
    readonly signatureB64: string;
    readonly nowEpochMs: number;
    readonly traceId: string;
  }): Promise<Result<true, BffError>> {
    if (params.header.alg !== "RS256" || typeof params.header.kid !== "string") {
      return makeAuthError(
        401,
        "AUTH_REJECTED",
        "Unsupported OIDC token algorithm.",
        params.traceId,
      );
    }
    const jwk = await this.resolveJwkByKid(params.jwksUrl, params.header.kid, params.nowEpochMs);
    if (!jwk) {
      return makeAuthError(401, "AUTH_REJECTED", "OIDC signing key not found.", params.traceId);
    }
    const sigBytes = decodeBase64UrlBytes(params.signatureB64);
    if (!sigBytes || sigBytes.byteLength === 0) {
      return makeAuthError(401, "AUTH_REJECTED", "Malformed OIDC signature.", params.traceId);
    }
    try {
      const cryptoKey = await crypto.subtle.importKey(
        "jwk",
        jwk,
        { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
        false,
        ["verify"],
      );
      const valid = await crypto.subtle.verify(
        "RSASSA-PKCS1-v1_5",
        cryptoKey,
        toArrayBuffer(sigBytes),
        toArrayBuffer(new TextEncoder().encode(params.signingInput)),
      );
      return valid
        ? { ok: true, value: true }
        : makeAuthError(
            401,
            "AUTH_REJECTED",
            "OIDC signature verification failed.",
            params.traceId,
          );
    } catch {
      return makeAuthError(
        401,
        "AUTH_REJECTED",
        "OIDC cryptographic check failed.",
        params.traceId,
      );
    }
  }

  public async verifyIdToken(params: {
    readonly provider: "apple" | "google";
    readonly rawToken: string;
    readonly expectedIssuers: readonly string[];
    readonly expectedAudiences: readonly string[];
    readonly expectedNonce?: string;
    readonly jwksUrl: string;
    readonly enforceSignature: boolean;
    readonly nowEpochMs: number;
    readonly traceId: string;
  }): Promise<Result<VerifiedOidcIdentity, BffError>> {
    const segments = extractJwtSegments(params.rawToken);
    if (!segments) {
      return makeAuthError(401, "AUTH_REJECTED", "Invalid identity token format.", params.traceId);
    }
    const header = decodeBase64UrlJsonObject(segments[0]);
    const payload = decodeBase64UrlJsonObject(segments[1]);
    if (!header || !payload) {
      return makeAuthError(401, "AUTH_REJECTED", "Invalid identity token payload.", params.traceId);
    }

    if (params.enforceSignature) {
      const sigRes = await this.verifyRs256Signature({
        jwksUrl: params.jwksUrl,
        header,
        signingInput: `${segments[0]}.${segments[1]}`,
        signatureB64: segments[2],
        nowEpochMs: params.nowEpochMs,
        traceId: params.traceId,
      });
      if (!sigRes.ok) {
        return sigRes;
      }
    }

    const subRes = validateOidcStandardClaims({
      provider: params.provider,
      payload,
      expectedIssuers: params.expectedIssuers,
      expectedAudiences: params.expectedAudiences,
      ...(params.expectedNonce !== undefined ? { expectedNonce: params.expectedNonce } : {}),
      enforceSignature: params.enforceSignature,
      nowEpochMs: params.nowEpochMs,
      traceId: params.traceId,
    });
    if (!subRes.ok) {
      return subRes;
    }

    return {
      ok: true,
      value: buildVerifiedOidcIdentity(params.provider, subRes.value, payload),
    };
  }
}

async function requestEphemeralXAccessToken(params: {
  readonly authorizationCode: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly tokenUrl: string;
  readonly fetchImpl: typeof fetch;
  readonly traceId: string;
}): Promise<Result<string, BffError>> {
  const form = new URLSearchParams({
    grant_type: "authorization_code",
    code: params.authorizationCode,
    redirect_uri: params.redirectUri,
    code_verifier: params.codeVerifier,
    client_id: params.clientId,
  });
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded",
    Accept: "application/json",
  };
  if (params.clientSecret && params.clientSecret.trim().length > 0) {
    const basicCreds = Buffer.from(`${params.clientId}:${params.clientSecret.trim()}`).toString(
      "base64",
    );
    headers.Authorization = `Basic ${basicCreds}`;
  }
  try {
    const resp = await params.fetchImpl(params.tokenUrl, {
      method: "POST",
      headers,
      body: form.toString(),
      signal: AbortSignal.timeout(8_000),
    });
    if (!resp.ok) {
      return makeAuthError(401, "AUTH_REJECTED", "X token exchange rejected.", params.traceId);
    }
    const payload = (await resp.json()) as { access_token?: unknown };
    const token = typeof payload.access_token === "string" ? payload.access_token.trim() : "";
    if (token.length === 0) {
      return makeAuthError(
        401,
        "AUTH_REJECTED",
        "X token response missing access token.",
        params.traceId,
      );
    }
    return { ok: true, value: token };
  } catch {
    return makeAuthError(401, "AUTH_REJECTED", "X token exchange failed.", params.traceId);
  }
}

export async function exchangeXAuthorizationCode(params: {
  readonly authorizationCode: string;
  readonly codeVerifier: string;
  readonly redirectUri: string;
  readonly clientId: string;
  readonly clientSecret?: string;
  readonly tokenUrl: string;
  readonly userInfoUrl: string;
  readonly fetchImpl: typeof fetch;
  readonly traceId: string;
}): Promise<Result<VerifiedXIdentity, BffError>> {
  const tokenRes = await requestEphemeralXAccessToken(params);
  if (!tokenRes.ok) {
    return tokenRes;
  }
  const ephemeralAccessToken = tokenRes.value;
  try {
    const userResp = await params.fetchImpl(params.userInfoUrl, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${ephemeralAccessToken}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(8_000),
    });
    if (!userResp.ok) {
      return makeAuthError(401, "AUTH_REJECTED", "X user profile lookup failed.", params.traceId);
    }
    const body = (await userResp.json()) as {
      data?: { id?: unknown; name?: unknown; username?: unknown };
    };
    const xUserId = typeof body.data?.id === "string" ? body.data.id.trim() : "";
    if (xUserId.length === 0) {
      return makeAuthError(401, "AUTH_REJECTED", "X profile missing user id.", params.traceId);
    }
    const rawDisplayName =
      typeof body.data?.name === "string" && body.data.name.trim().length > 0
        ? body.data.name.trim()
        : typeof body.data?.username === "string" && body.data.username.trim().length > 0
          ? body.data.username.trim()
          : undefined;
    return {
      ok: true,
      value: {
        providerSubHash: sha256HexSync(`x:${xUserId}`),
        ...(rawDisplayName ? { displayName: rawDisplayName.slice(0, 80) } : {}),
      },
    };
  } catch {
    return makeAuthError(401, "AUTH_REJECTED", "X user lookup request failed.", params.traceId);
  }
}
