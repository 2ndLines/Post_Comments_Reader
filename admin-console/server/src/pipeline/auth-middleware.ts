import crypto from "node:crypto";
import type { Context, MiddlewareHandler } from "hono";
import type { z } from "zod";
import {
  type AdminBearerClaims,
  AdminBearerClaimsSchema,
  type AdminErrorCode,
  type AdminErrorPayload,
  type AdminGovernanceConfig,
  type AdminRole,
  IdempotencyKeyHeaderSchema,
} from "../domain/contracts.ts";
import { hasAnyRequiredRole } from "../domain/rbac.ts";

export interface AdminAppEnv {
  Variables: {
    traceId: string;
    adminClaims: AdminBearerClaims;
    sourceIpMasked: string;
  };
}

const VALID_BASE64_TOKEN_REGEX = /^[A-Za-z0-9+/_-]+={0,2}$/;

export function encodeAdminBearerToken(claims: AdminBearerClaims): string {
  return Buffer.from(JSON.stringify(claims), "utf8").toString("base64url");
}

export function decodeAdminBearerToken(authHeader: string | undefined): AdminBearerClaims | null {
  if (authHeader === undefined) {
    return null;
  }
  const trimmed = authHeader.trim();
  if (!trimmed.toLowerCase().startsWith("bearer ")) {
    return null;
  }
  const rawToken = trimmed.slice(7).trim();
  if (rawToken.length === 0 || !VALID_BASE64_TOKEN_REGEX.test(rawToken)) {
    return null;
  }

  try {
    const standardBase64 = rawToken.replace(/-/g, "+").replace(/_/g, "/");
    const padRemainder = standardBase64.length % 4;
    const padded =
      padRemainder === 0 ? standardBase64 : `${standardBase64}${"=".repeat(4 - padRemainder)}`;
    const jsonText = Buffer.from(padded, "base64").toString("utf8");
    const rawParsed: unknown = JSON.parse(jsonText);
    const verified = AdminBearerClaimsSchema.safeParse(rawParsed);
    return verified.success ? verified.data : null;
  } catch {
    return null;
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

export function createZeroTrustAuthMiddleware(
  config: AdminGovernanceConfig,
  clockEpochMs: () => number,
): MiddlewareHandler<AdminAppEnv> {
  return async (c, next) => {
    const traceId = `trc_${crypto.randomUUID().replace(/-/g, "").slice(0, 16)}`;
    c.set("traceId", traceId);

    const claims = decodeAdminBearerToken(c.req.header("Authorization"));
    if (claims === null) {
      return jsonAdminError(
        c,
        401,
        "ADMIN_UNAUTHENTICATED",
        "Missing or malformed Zero-Trust Admin Bearer token",
      );
    }

    if (claims.mfa_verified !== true) {
      return jsonAdminError(
        c,
        401,
        "ADMIN_MFA_REQUIRED",
        "Hardware or TOTP multi-factor authentication is required",
      );
    }

    const nowEpochMs = clockEpochMs();
    const idleTimeoutMs = config.idleTimeoutMin * 60_000;
    if (
      claims.last_active_epoch_ms !== undefined &&
      nowEpochMs - claims.last_active_epoch_ms > idleTimeoutMs
    ) {
      return jsonAdminError(
        c,
        401,
        "ADMIN_SESSION_IDLE_EXPIRED",
        `Admin session exceeded idle timeout of ${config.idleTimeoutMin} minutes`,
      );
    }

    const headerRegion = c.req.header("X-Admin-Region");
    if (headerRegion !== claims.bound_region || claims.bound_region !== config.serverRegion) {
      return jsonAdminError(
        c,
        403,
        "ADMIN_REGION_MISMATCH",
        "Admin token bound_region, X-Admin-Region header, and instance deployment region must match",
      );
    }

    c.set("adminClaims", claims);
    c.set("sourceIpMasked", maskClientIpAddress(c.req.header("X-Forwarded-For")));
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
