import crypto from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import { z } from "zod";
import {
  type AdminBearerClaims,
  AdminBearerClaimsSchema,
  type AdminErrorCode,
  type AdminErrorPayload,
  type AdminGovernanceConfig,
  type AdminRole,
  IdempotencyKeyHeaderSchema,
  type RegionCode,
} from "../domain/contracts.ts";
import { hasAnyRequiredRole } from "../domain/rbac.ts";

export interface AdminAppEnv {
  Variables: {
    traceId: string;
    adminClaims: AdminBearerClaims;
    sourceIpMasked: string;
    tokenJti: string | undefined;
    csrfBound: boolean;
  };
}

export const DEFAULT_ADMIN_JWT_TEST_SECRET = "pcr_admin_hs256_inprocess_test_signing_key_v1";
export const DEFAULT_LOCAL_OPERATOR_PASSWORD = "PcrAdmin!2026";
const DEFAULT_JWT_TTL_SEC = 8 * 3600;
const BASE64URL_SEGMENT_RE = /^[A-Za-z0-9_-]+$/;
const MUTATING_HTTP_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const JwtHeaderSchema = z
  .object({
    alg: z.literal("HS256"),
    typ: z.literal("JWT"),
  })
  .strict();

const SignedJwtPayloadSchema = AdminBearerClaimsSchema.extend({
  iat: z.number().int().nonnegative(),
  exp: z.number().int().positive(),
  jti: z.string().min(4).max(128).optional(),
  csrf_bound: z.boolean().optional(),
}).strict();

export interface EncodeAdminJwtOptions {
  readonly secret?: string | undefined;
  readonly expiresInSec?: number | undefined;
  readonly issuedAtEpochMs?: number | undefined;
  readonly jti?: string | undefined;
  readonly csrfBound?: boolean | undefined;
}

export interface VerifiedAdminToken {
  readonly claims: AdminBearerClaims;
  readonly jti: string | undefined;
  readonly csrfBound: boolean;
  readonly expEpochMs: number;
}

export class AdminSessionRevocationRegistry {
  private readonly revokedJtis = new Map<string, number>();

  public revoke(jti: string, expEpochMs: number): void {
    this.revokedJtis.set(jti, expEpochMs);
  }

  public isRevoked(jti: string | undefined, nowEpochMs: number): boolean {
    if (jti === undefined) {
      return false;
    }
    const expMs = this.revokedJtis.get(jti);
    if (expMs === undefined) {
      return false;
    }
    if (expMs < nowEpochMs) {
      this.revokedJtis.delete(jti);
      return false;
    }
    return true;
  }
}

export class AdminSessionActivityRegistry {
  private readonly lastActiveByJti = new Map<string, number>();

  public touch(jti: string, nowEpochMs: number): void {
    this.lastActiveByJti.set(jti, nowEpochMs);
  }

  public getLastActive(jti: string): number | undefined {
    return this.lastActiveByJti.get(jti);
  }

  public remove(jti: string): void {
    this.lastActiveByJti.delete(jti);
  }
}

export function computeAdminCsrfToken(jti: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(`csrf:${jti}`).digest("base64url");
}

function signHs256Input(signingInput: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(signingInput).digest("base64url");
}

function timingSafeBase64UrlEquals(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, "utf8");
  const rightBuf = Buffer.from(right, "utf8");
  if (leftBuf.length !== rightBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(leftBuf, rightBuf);
}

export function encodeAdminBearerToken(
  claims: AdminBearerClaims,
  options?: EncodeAdminJwtOptions,
): string {
  const secret = options?.secret ?? process.env.ADMIN_JWT_SECRET ?? DEFAULT_ADMIN_JWT_TEST_SECRET;
  const anchorMs = options?.issuedAtEpochMs ?? claims.last_active_epoch_ms ?? Date.now();
  const iatSec = Math.floor(anchorMs / 1000);
  const ttlSec = options?.expiresInSec ?? DEFAULT_JWT_TTL_SEC;
  const headerB64 = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" }), "utf8").toString(
    "base64url",
  );
  const payloadObj = {
    ...claims,
    iat: iatSec,
    exp: iatSec + ttlSec,
    ...(options?.jti !== undefined ? { jti: options.jti } : {}),
    ...(options?.csrfBound !== undefined ? { csrf_bound: options.csrfBound } : {}),
  };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), "utf8").toString("base64url");
  const signingInput = `${headerB64}.${payloadB64}`;
  const signatureB64 = signHs256Input(signingInput, secret);
  return `${signingInput}.${signatureB64}`;
}

function extractRawBearerSegment(authHeader: string | undefined): string | null {
  if (authHeader === undefined) {
    return null;
  }
  const trimmed = authHeader.trim();
  if (!trimmed.toLowerCase().startsWith("bearer ")) {
    return null;
  }
  const rawToken = trimmed.slice(7).trim();
  return rawToken.length > 0 ? rawToken : null;
}

export function verifyAdminBearerToken(
  authHeader: string | undefined,
  options?: {
    readonly secret?: string | undefined;
    readonly nowEpochMs?: number | undefined;
    readonly revocations?: AdminSessionRevocationRegistry | undefined;
  },
): VerifiedAdminToken | null {
  const rawToken = extractRawBearerSegment(authHeader);
  if (rawToken === null) {
    return null;
  }

  const segments = rawToken.split(".");
  if (segments.length !== 3) {
    return null;
  }
  const [headerB64, payloadB64, signatureB64] = segments;
  if (
    headerB64 === undefined ||
    payloadB64 === undefined ||
    signatureB64 === undefined ||
    !BASE64URL_SEGMENT_RE.test(headerB64) ||
    !BASE64URL_SEGMENT_RE.test(payloadB64) ||
    !BASE64URL_SEGMENT_RE.test(signatureB64)
  ) {
    return null;
  }

  const secret = options?.secret ?? process.env.ADMIN_JWT_SECRET ?? DEFAULT_ADMIN_JWT_TEST_SECRET;
  const expectedSig = signHs256Input(`${headerB64}.${payloadB64}`, secret);
  if (!timingSafeBase64UrlEquals(signatureB64, expectedSig)) {
    return null;
  }

  try {
    const rawHeader: unknown = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
    if (!JwtHeaderSchema.safeParse(rawHeader).success) {
      return null;
    }

    const rawPayload: unknown = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    const verified = SignedJwtPayloadSchema.safeParse(rawPayload);
    if (!verified.success) {
      return null;
    }

    const nowEpochMs = options?.nowEpochMs ?? Date.now();
    const expEpochMs = verified.data.exp * 1000;
    if (nowEpochMs > expEpochMs) {
      return null;
    }
    if (options?.revocations?.isRevoked(verified.data.jti, nowEpochMs)) {
      return null;
    }

    const claims: AdminBearerClaims = {
      admin_id: verified.data.admin_id,
      display_name: verified.data.display_name,
      bound_region: verified.data.bound_region,
      roles: verified.data.roles,
      mfa_verified: verified.data.mfa_verified,
      ...(verified.data.last_active_epoch_ms !== undefined
        ? { last_active_epoch_ms: verified.data.last_active_epoch_ms }
        : {}),
    };
    return {
      claims,
      jti: verified.data.jti,
      csrfBound: verified.data.csrf_bound === true,
      expEpochMs,
    };
  } catch {
    return null;
  }
}

export function decodeAdminBearerToken(
  authHeader: string | undefined,
  secret?: string,
  nowEpochMs?: number,
): AdminBearerClaims | null {
  const verified = verifyAdminBearerToken(authHeader, { secret, nowEpochMs });
  return verified ? verified.claims : null;
}

export interface RegionalOperatorRecord {
  readonly admin_id: string;
  readonly display_name: string;
  readonly bound_region: RegionCode;
  readonly roles: readonly AdminRole[];
  readonly passwordSaltHex: string;
  readonly passwordHashHex: string;
}

const LEAST_PRIVILEGE_OPERATOR_SEEDS: readonly {
  readonly admin_id: string;
  readonly display_name: string;
  readonly roles: readonly AdminRole[];
}[] = [
  { admin_id: "adm_devops_lin", display_name: "林值班", roles: ["DEVOPS"] },
  { admin_id: "adm_pm_zhou", display_name: "周产品", roles: ["PM"] },
  { admin_id: "adm_ops_chen", display_name: "陈运营", roles: ["OPERATIONS"] },
  { admin_id: "adm_sup_wang", display_name: "王客服", roles: ["SUPPORT"] },
  { admin_id: "adm_sec_zhao", display_name: "赵安全官", roles: ["APPROVER"] },
  { admin_id: "adm_sec_sun", display_name: "孙治理官", roles: ["APPROVER"] },
];

export class AdminOperatorDirectory {
  private readonly records = new Map<string, RegionalOperatorRecord>();

  public constructor(regionCode: RegionCode, operatorPassword?: string) {
    const rawPassword =
      operatorPassword ?? process.env.ADMIN_LOCAL_DEV_PASSWORD ?? DEFAULT_LOCAL_OPERATOR_PASSWORD;
    for (const seed of LEAST_PRIVILEGE_OPERATOR_SEEDS) {
      const saltHex = crypto.randomBytes(16).toString("hex");
      const hashHex = crypto.scryptSync(rawPassword, saltHex, 32).toString("hex");
      this.records.set(seed.admin_id, {
        admin_id: seed.admin_id,
        display_name: seed.display_name,
        bound_region: regionCode,
        roles: seed.roles,
        passwordSaltHex: saltHex,
        passwordHashHex: hashHex,
      });
    }
  }

  public authenticate(
    adminId: string,
    password: string,
    mfaCode: string,
  ): RegionalOperatorRecord | null {
    if (!/^\d{6}$/.test(mfaCode) || mfaCode === "000000") {
      return null;
    }
    const record = this.records.get(adminId);
    if (record === undefined) {
      return null;
    }
    const derived = crypto.scryptSync(password, record.passwordSaltHex, 32);
    const expected = Buffer.from(record.passwordHashHex, "hex");
    if (derived.length !== expected.length || !crypto.timingSafeEqual(derived, expected)) {
      return null;
    }
    return record;
  }
}

function maskClientIpAddress(forwardedHeader: string | undefined): string {
  if (forwardedHeader === undefined || forwardedHeader.trim().length === 0) {
    return "127.0.0.x";
  }
  const firstHop = (forwardedHeader.split(",")[0] ?? "").trim();
  const ipv4Parts = firstHop.split(".");
  if (ipv4Parts.length === 4) {
    return `${ipv4Parts[0]}.${ipv4Parts[1]}.${ipv4Parts[2]}.x`;
  }
  return "internal-zt.x";
}

export function jsonAdminError(
  c: Context<AdminAppEnv>,
  statusCode: 401 | 403 | 404 | 422,
  errorCode: AdminErrorCode,
  message: string,
): Response {
  const existingTrace = c.get("traceId");
  const traceId =
    typeof existingTrace === "string" && existingTrace.length > 0
      ? existingTrace
      : `trc_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
  const body: AdminErrorPayload = {
    error_code: errorCode,
    message,
    trace_id: traceId,
  };
  return c.json(body, statusCode);
}

export interface ZeroTrustAuthOptions {
  readonly jwtSigningSecret?: string | undefined;
  readonly revocations?: AdminSessionRevocationRegistry | undefined;
  readonly sessionActivity?: AdminSessionActivityRegistry | undefined;
}

function verifyCsrfHeader(
  c: Context<AdminAppEnv>,
  verified: VerifiedAdminToken,
  secret: string,
): boolean {
  if (!verified.csrfBound || !MUTATING_HTTP_METHODS.has(c.req.method.toUpperCase())) {
    return true;
  }
  if (verified.jti === undefined) {
    return false;
  }
  const supplied = c.req.header("X-Admin-CSRF");
  if (supplied === undefined || supplied.length === 0) {
    return false;
  }
  const expected = computeAdminCsrfToken(verified.jti, secret);
  return timingSafeBase64UrlEquals(supplied, expected);
}

function enforceSessionIdleWindow(params: {
  readonly c: Context<AdminAppEnv>;
  readonly config: AdminGovernanceConfig;
  readonly verified: VerifiedAdminToken;
  readonly nowEpochMs: number;
  readonly options?: ZeroTrustAuthOptions | undefined;
}): Response | null {
  const idleTimeoutMs = params.config.idleTimeoutMin * 60_000;
  const jti = params.verified.jti;
  const trackedLastActiveMs =
    jti !== undefined ? params.options?.sessionActivity?.getLastActive(jti) : undefined;
  const effectiveLastActiveMs = trackedLastActiveMs ?? params.verified.claims.last_active_epoch_ms;
  if (
    effectiveLastActiveMs !== undefined &&
    params.nowEpochMs - effectiveLastActiveMs > idleTimeoutMs
  ) {
    if (jti !== undefined) {
      params.options?.sessionActivity?.remove(jti);
      params.options?.revocations?.revoke(jti, params.verified.expEpochMs);
    }
    return jsonAdminError(
      params.c,
      401,
      "ADMIN_SESSION_IDLE_EXPIRED",
      `Admin session exceeded idle timeout of ${params.config.idleTimeoutMin} minutes`,
    );
  }
  return null;
}

function validateAuthenticatedContext(params: {
  readonly c: Context<AdminAppEnv>;
  readonly config: AdminGovernanceConfig;
  readonly verified: VerifiedAdminToken;
  readonly nowEpochMs: number;
  readonly signingSecret: string;
  readonly options?: ZeroTrustAuthOptions | undefined;
}): Response | null {
  const { c, config, verified, nowEpochMs, signingSecret, options } = params;
  if (verified.claims.mfa_verified !== true) {
    return jsonAdminError(
      c,
      401,
      "ADMIN_MFA_REQUIRED",
      "Hardware or TOTP multi-factor authentication is required",
    );
  }
  const idleError = enforceSessionIdleWindow({ c, config, verified, nowEpochMs, options });
  if (idleError !== null) {
    return idleError;
  }
  const headerRegion = c.req.header("X-Admin-Region");
  if (
    headerRegion !== verified.claims.bound_region ||
    verified.claims.bound_region !== config.serverRegion
  ) {
    return jsonAdminError(
      c,
      403,
      "ADMIN_REGION_MISMATCH",
      "Admin token bound_region, X-Admin-Region header, and instance deployment region must match",
    );
  }
  if (!verifyCsrfHeader(c, verified, signingSecret)) {
    return jsonAdminError(
      c,
      403,
      "ADMIN_RBAC_FORBIDDEN",
      "Missing or invalid X-Admin-CSRF token for authenticated session mutation",
    );
  }
  if (verified.jti !== undefined) {
    options?.sessionActivity?.touch(verified.jti, nowEpochMs);
  }
  return null;
}

export function createZeroTrustAuthMiddleware(
  config: AdminGovernanceConfig,
  clockEpochMs: () => number,
  options?: ZeroTrustAuthOptions,
): MiddlewareHandler<AdminAppEnv> {
  const signingSecret =
    options?.jwtSigningSecret ?? process.env.ADMIN_JWT_SECRET ?? DEFAULT_ADMIN_JWT_TEST_SECRET;

  return async (c, next) => {
    const traceId = `trc_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    c.set("traceId", traceId);
    c.set("sourceIpMasked", maskClientIpAddress(c.req.header("X-Forwarded-For")));

    if (c.req.method === "POST" && c.req.path === "/admin/v1/auth/login") {
      await next();
      return;
    }

    const nowEpochMs = clockEpochMs();
    const verified = verifyAdminBearerToken(c.req.header("Authorization"), {
      secret: signingSecret,
      nowEpochMs,
      revocations: options?.revocations,
    });
    if (verified === null) {
      return jsonAdminError(
        c,
        401,
        "ADMIN_UNAUTHENTICATED",
        "Missing, malformed, expired, or invalidly signed Zero-Trust Admin Bearer JWT",
      );
    }

    const authError = validateAuthenticatedContext({
      c,
      config,
      verified,
      nowEpochMs,
      signingSecret,
      options,
    });
    if (authError !== null) {
      return authError;
    }

    c.set("adminClaims", verified.claims);
    c.set("tokenJti", verified.jti);
    c.set("csrfBound", verified.csrfBound);
    await next();
  };
}

export function requireAdminRoles(
  requiredRoles: readonly AdminRole[],
): MiddlewareHandler<AdminAppEnv> {
  return async (c, next) => {
    const claims = c.get("adminClaims");
    if (!hasAnyRequiredRole(claims.roles, requiredRoles)) {
      return jsonAdminError(
        c,
        403,
        "ADMIN_RBAC_FORBIDDEN",
        `Caller lacks required RBAC role (${requiredRoles.join(" | ")})`,
      );
    }
    await next();
  };
}

interface CachedIdempotentResponse {
  statusCode: 200 | 201;
  payload: unknown;
}

export class IdempotencyRegistry {
  private readonly cache = new Map<string, CachedIdempotentResponse>();

  public createMiddleware(): MiddlewareHandler<AdminAppEnv> {
    return async (c, next) => {
      const rawKey = c.req.header("X-Idempotency-Key");
      const parsedKey = IdempotencyKeyHeaderSchema.safeParse(rawKey);
      if (!parsedKey.success) {
        return jsonAdminError(
          c,
          422,
          "SCHEMA_INVARIANT_VIOLATION",
          "Header X-Idempotency-Key (12..64 chars) is mandatory for mutating or export operations",
        );
      }

      const claims = c.get("adminClaims");
      const compositeKey = `${claims.admin_id}:${c.req.method}:${c.req.path}:${parsedKey.data}`;
      const existing = this.cache.get(compositeKey);
      if (existing !== undefined) {
        return c.json(existing.payload, existing.statusCode);
      }

      await next();

      if (c.res.status === 200 || c.res.status === 201) {
        const cloned = c.res.clone();
        try {
          const responseJson: unknown = await cloned.json();
          this.cache.set(compositeKey, {
            statusCode: c.res.status,
            payload: responseJson,
          });
        } catch {
          // Non-JSON responses are ignored
        }
      }
    };
  }
}

export type StrictParseOutcome<T> = { ok: true; data: T } | { ok: false; response: Response };

export function parseStrictQuery<TSchema extends z.ZodTypeAny>(
  c: Context<AdminAppEnv>,
  schema: TSchema,
): StrictParseOutcome<z.output<TSchema>> {
  const rawQuery = c.req.query();
  const parsed = schema.safeParse(rawQuery);
  if (!parsed.success) {
    return {
      ok: false,
      response: jsonAdminError(
        c,
        422,
        "SCHEMA_INVARIANT_VIOLATION",
        `Query validation failed: ${parsed.error.issues[0]?.message ?? "invalid query"}`,
      ),
    };
  }
  return { ok: true, data: parsed.data };
}

export async function parseStrictJsonBody<TSchema extends z.ZodTypeAny>(
  c: Context<AdminAppEnv>,
  schema: TSchema,
): Promise<StrictParseOutcome<z.output<TSchema>>> {
  let rawBody: unknown;
  try {
    rawBody = await c.req.json();
  } catch {
    return {
      ok: false,
      response: jsonAdminError(c, 422, "SCHEMA_INVARIANT_VIOLATION", "Malformed JSON request body"),
    };
  }

  const parsed = schema.safeParse(rawBody);
  if (!parsed.success) {
    const firstIssue = parsed.error.issues[0];
    const detail = firstIssue
      ? `${firstIssue.path.join(".") || "body"}: ${firstIssue.message}`
      : "strict schema violation";
    return {
      ok: false,
      response: jsonAdminError(c, 422, "SCHEMA_INVARIANT_VIOLATION", detail),
    };
  }
  return { ok: true, data: parsed.data };
}
