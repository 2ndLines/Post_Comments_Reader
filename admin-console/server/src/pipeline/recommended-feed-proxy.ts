import type { Context, Hono } from "hono";
import type { AdminGovernanceConfig } from "../domain/contracts.ts";
import { selectActorRole } from "../domain/rbac.ts";
import type { GovernanceStorePort } from "../ports/index.ts";
import {
  type AdminAppEnv,
  type IdempotencyRegistry,
  jsonAdminError,
  requireAdminRoles,
} from "./auth-middleware.ts";

export interface RecommendedFeedProxyDeps {
  readonly bffOrigin: string;
  readonly fetchImpl: typeof fetch;
  readonly config: AdminGovernanceConfig;
  readonly store: GovernanceStorePort;
  readonly clockEpochMs: () => number;
  readonly idempotency: IdempotencyRegistry;
}

const SAFE_CACHE_KEY_RE = /^[a-zA-Z0-9_-]{8,140}$/;

function isRecordObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mapUpstreamHttpStatus(status: number): 401 | 403 | 404 | 422 {
  if (status === 401 || status === 403 || status === 404) {
    return status;
  }
  return 422;
}

function mapUpstreamErrorCode(status: number) {
  if (status === 404) {
    return "RESOURCE_NOT_FOUND" as const;
  }
  if (status === 401) {
    return "ADMIN_UNAUTHENTICATED" as const;
  }
  if (status === 403) {
    return "ADMIN_RBAC_FORBIDDEN" as const;
  }
  return "SCHEMA_INVARIANT_VIOLATION" as const;
}

async function parseJsonSafe(res: Response): Promise<unknown> {
  try {
    return (await res.json()) as unknown;
  } catch {
    return null;
  }
}

async function parseRequestJsonBody(
  c: Context<AdminAppEnv>,
): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = await c.req.json();
    return isRecordObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function forwardJsonToBff(
  c: Context<AdminAppEnv>,
  deps: RecommendedFeedProxyDeps,
  params: {
    readonly method: "GET" | "POST" | "PATCH" | "DELETE";
    readonly upstreamPath: string;
    readonly bodyObj?: Record<string, unknown>;
  },
): Promise<
  | { readonly ok: true; readonly status: number; readonly data: unknown }
  | { readonly ok: false; readonly response: Response }
> {
  const url = `${deps.bffOrigin.replace(/\/+$/, "")}${params.upstreamPath}`;
  let upstream: Response;
  try {
    upstream = await deps.fetchImpl(url, {
      method: params.method,
      headers: {
        ...(params.bodyObj ? { "Content-Type": "application/json" } : {}),
        "X-Trace-ID": c.get("traceId"),
      },
      ...(params.bodyObj ? { body: JSON.stringify(params.bodyObj) } : {}),
    });
  } catch {
    return {
      ok: false,
      response: jsonAdminError(
        c,
        422,
        "SCHEMA_INVARIANT_VIOLATION",
        "Regional BFF recommended feed upstream is unavailable.",
      ),
    };
  }

  const parsed = await parseJsonSafe(upstream);
  if (!upstream.ok) {
    const upstreamMessage =
      isRecordObject(parsed) && typeof parsed.message === "string"
        ? parsed.message
        : `Upstream BFF returned HTTP ${upstream.status}`;
    return {
      ok: false,
      response: jsonAdminError(
        c,
        mapUpstreamHttpStatus(upstream.status),
        mapUpstreamErrorCode(upstream.status),
        upstreamMessage,
      ),
    };
  }

  return { ok: true, status: upstream.status, data: parsed };
}

async function handleProxyAudioSlice(
  c: Context<AdminAppEnv>,
  deps: RecommendedFeedProxyDeps,
): Promise<Response> {
  const cacheKey = c.req.param("cache_key") ?? "";
  if (!SAFE_CACHE_KEY_RE.test(cacheKey)) {
    return jsonAdminError(c, 422, "SCHEMA_INVARIANT_VIOLATION", "Invalid public audio cache key.");
  }
  const url = `${deps.bffOrigin.replace(/\/+$/, "")}/v2/streams/audio/public/${encodeURIComponent(cacheKey)}`;
  let upstream: Response;
  try {
    upstream = await deps.fetchImpl(url, { method: "GET" });
  } catch {
    return jsonAdminError(
      c,
      422,
      "SCHEMA_INVARIANT_VIOLATION",
      "Regional BFF audio upstream is unavailable.",
    );
  }
  if (!upstream.ok) {
    return jsonAdminError(
      c,
      upstream.status === 404 ? 404 : 422,
      upstream.status === 404 ? "RESOURCE_NOT_FOUND" : "SCHEMA_INVARIANT_VIOLATION",
      "Public warmed audio slice was not found.",
    );
  }
  const bytes = await upstream.arrayBuffer();
  return new Response(bytes, {
    status: 200,
    headers: {
      "Content-Type": upstream.headers.get("content-type") ?? "audio/wav",
      "Cache-Control": "no-store",
    },
  });
}

export function registerRecommendedFeedProxyRoutes(
  app: Hono<AdminAppEnv>,
  deps: RecommendedFeedProxyDeps,
): void {
  const idemGuard = deps.idempotency.createMiddleware();

  app.get(
    "/admin/v1/operations/recommended-feed",
    requireAdminRoles(["PM", "OPERATIONS", "APPROVER"]),
    async (c) => {
      const search = new URLSearchParams();
      const region = c.req.query("region");
      const status = c.req.query("status");
      if (region) search.set("region", region);
      if (status) search.set("status", status);
      const qs = search.toString();
      const forwarded = await forwardJsonToBff(c, deps, {
        method: "GET",
        upstreamPath: `/v2/ops/feed/posts${qs ? `?${qs}` : ""}`,
      });
      if (!forwarded.ok) return forwarded.response;
      return c.json(forwarded.data, 200);
    },
  );

  app.get(
    "/admin/v1/operations/recommended-feed/audio/:cache_key",
    requireAdminRoles(["PM", "OPERATIONS", "APPROVER"]),
    (c) => handleProxyAudioSlice(c, deps),
  );

  app.get(
    "/admin/v1/operations/recommended-feed/:post_id",
    requireAdminRoles(["PM", "OPERATIONS", "APPROVER"]),
    async (c) => {
      const postId = c.req.param("post_id") ?? "";
      const forwarded = await forwardJsonToBff(c, deps, {
        method: "GET",
        upstreamPath: `/v2/ops/feed/posts/${encodeURIComponent(postId)}`,
      });
      if (!forwarded.ok) return forwarded.response;
      return c.json(forwarded.data, 200);
    },
  );

  app.post(
    "/admin/v1/operations/recommended-feed/import",
    requireAdminRoles(["OPERATIONS"]),
    idemGuard,
    async (c) => {
      const body = await parseRequestJsonBody(c);
      if (!body) {
        return jsonAdminError(c, 422, "SCHEMA_INVARIANT_VIOLATION", "Invalid JSON request body.");
      }
      const claims = c.get("adminClaims");
      const forwarded = await forwardJsonToBff(c, deps, {
        method: "POST",
        upstreamPath: "/v2/ops/feed/posts/import",
        bodyObj: {
          ...body,
          region: typeof body.region === "string" ? body.region : "Global-Region",
          updated_by: claims.admin_id,
        },
      });
      if (!forwarded.ok) return forwarded.response;
      return c.json(forwarded.data, 201);
    },
  );

  app.post(
    "/admin/v1/operations/recommended-feed/:post_id/update",
    requireAdminRoles(["OPERATIONS"]),
    idemGuard,
    async (c) => {
      const postId = c.req.param("post_id") ?? "";
      const body = await parseRequestJsonBody(c);
      if (!body) {
        return jsonAdminError(c, 422, "SCHEMA_INVARIANT_VIOLATION", "Invalid JSON request body.");
      }
      const claims = c.get("adminClaims");
      const forwarded = await forwardJsonToBff(c, deps, {
        method: "PATCH",
        upstreamPath: `/v2/ops/feed/posts/${encodeURIComponent(postId)}`,
        bodyObj: {
          ...body,
          updated_by: claims.admin_id,
        },
      });
      if (!forwarded.ok) return forwarded.response;
      return c.json(forwarded.data, 200);
    },
  );

  app.post(
    "/admin/v1/operations/recommended-feed/:post_id/warmup",
    requireAdminRoles(["OPERATIONS"]),
    idemGuard,
    async (c) => {
      const postId = c.req.param("post_id") ?? "";
      const body = (await parseRequestJsonBody(c)) ?? {};
      const claims = c.get("adminClaims");
      const forwarded = await forwardJsonToBff(c, deps, {
        method: "POST",
        upstreamPath: `/v2/ops/feed/posts/${encodeURIComponent(postId)}/warmup`,
        bodyObj: {
          ...body,
          updated_by: claims.admin_id,
        },
      });
      if (!forwarded.ok) return forwarded.response;
      return c.json(forwarded.data, 200);
    },
  );

  app.post(
    "/admin/v1/operations/recommended-feed/:post_id/takedown",
    requireAdminRoles(["OPERATIONS"]),
    idemGuard,
    async (c) => {
      const postId = c.req.param("post_id") ?? "";
      const body = await parseRequestJsonBody(c);
      if (!body || typeof body.reason !== "string" || body.reason.trim().length < 2) {
        return jsonAdminError(
          c,
          422,
          "SCHEMA_INVARIANT_VIOLATION",
          "Emergency takedown requires a non-empty reason.",
        );
      }
      const claims = c.get("adminClaims");
      const forwarded = await forwardJsonToBff(c, deps, {
        method: "POST",
        upstreamPath: `/v2/ops/feed/posts/${encodeURIComponent(postId)}/takedown`,
        bodyObj: {
          reason: body.reason.trim(),
          updated_by: claims.admin_id,
        },
      });
      if (!forwarded.ok) return forwarded.response;

      const removedCount =
        isRecordObject(forwarded.data) && typeof forwarded.data.removed_cache_entries === "number"
          ? forwarded.data.removed_cache_entries
          : 0;
      const freedBytes =
        isRecordObject(forwarded.data) && typeof forwarded.data.freed_bytes === "number"
          ? forwarded.data.freed_bytes
          : 0;

      deps.store.appendAuditLog({
        regionCode: deps.config.serverRegion,
        occurredAtEpochMs: deps.clockEpochMs(),
        actorAdminId: claims.admin_id,
        actorRole: selectActorRole(claims.roles, ["OPERATIONS"]),
        sourceIpMasked: c.get("sourceIpMasked"),
        actionKind: "PUBLIC_CACHE_PURGE",
        targetResourceId: postId,
        afterSnapshotJson: JSON.stringify({
          operation: "RECOMMENDED_FEED_TAKEDOWN",
          post_id: postId,
          removed_cache_entries: removedCount,
          freed_bytes: freedBytes,
        }),
      });

      return c.json(forwarded.data, 200);
    },
  );

  app.post(
    "/admin/v1/operations/recommended-feed/:post_id/summarize",
    requireAdminRoles(["OPERATIONS"]),
    idemGuard,
    async (c) => {
      const postId = c.req.param("post_id") ?? "";
      const body = (await parseRequestJsonBody(c)) ?? {};
      const claims = c.get("adminClaims");
      const forwarded = await forwardJsonToBff(c, deps, {
        method: "POST",
        upstreamPath: `/v2/ops/feed/posts/${encodeURIComponent(postId)}/summarize`,
        bodyObj: {
          ...body,
          updated_by: claims.admin_id,
        },
      });
      if (!forwarded.ok) return forwarded.response;
      return c.json(forwarded.data, 200);
    },
  );

  app.post(
    "/admin/v1/operations/recommended-feed/:post_id/delete",
    requireAdminRoles(["OPERATIONS"]),
    idemGuard,
    async (c) => {
      const postId = c.req.param("post_id") ?? "";
      const claims = c.get("adminClaims");
      const forwarded = await forwardJsonToBff(c, deps, {
        method: "DELETE",
        upstreamPath: `/v2/ops/feed/posts/${encodeURIComponent(postId)}`,
      });
      if (!forwarded.ok) return forwarded.response;

      const removedCount =
        isRecordObject(forwarded.data) && typeof forwarded.data.removed_cache_entries === "number"
          ? forwarded.data.removed_cache_entries
          : 0;
      deps.store.appendAuditLog({
        regionCode: deps.config.serverRegion,
        occurredAtEpochMs: deps.clockEpochMs(),
        actorAdminId: claims.admin_id,
        actorRole: selectActorRole(claims.roles, ["OPERATIONS"]),
        sourceIpMasked: c.get("sourceIpMasked"),
        actionKind: "PUBLIC_CACHE_PURGE",
        targetResourceId: postId,
        afterSnapshotJson: JSON.stringify({
          operation: "RECOMMENDED_FEED_DELETE",
          post_id: postId,
          removed_cache_entries: removedCount,
        }),
      });
      return c.json(forwarded.data, 200);
    },
  );
}
