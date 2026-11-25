import type { Context, Hono } from "hono";
import { z } from "zod";
import { type AdminGovernanceConfig, RegionCodeSchema } from "../domain/contracts.ts";
import { selectActorRole } from "../domain/rbac.ts";
import type { GovernanceStorePort } from "../ports/index.ts";
import {
  type AdminAppEnv,
  type IdempotencyRegistry,
  jsonAdminError,
  parseStrictJsonBody,
  parseStrictQuery,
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
const SAFE_POST_ID_RE = /^[a-zA-Z0-9_-]{2,128}$/;

const RecommendedFeedStatusSchema = z.enum(["DRAFT", "PUBLISHED", "ARCHIVED"]);
const RecommendedMediaKindSchema = z.enum(["NONE", "IMAGE", "VIDEO"]);
const RecommendedUnitKindSchema = z.enum(["POST_BODY", "VIDEO_TRANSCRIPT", "COMMENT"]);

const RecommendedFeedListQuerySchema = z
  .object({
    region: RegionCodeSchema.optional(),
    status: RecommendedFeedStatusSchema.optional(),
  })
  .strict();

const RecommendedFeedImportUrlSchema = z
  .object({
    mode: z.literal("url"),
    region: RegionCodeSchema.optional(),
    source_url: z.string().url().max(2048),
    title: z.string().min(1).max(300).optional(),
    excerpt: z.string().max(1000).optional(),
    media_kind: RecommendedMediaKindSchema.optional(),
    detected_source_lang: z.string().min(2).max(16).optional(),
    auto_summarize: z.boolean().optional(),
    summary_lang: z.string().min(2).max(16).optional(),
    sort_order: z.number().int().min(0).max(10_000).optional(),
  })
  .strict();

const RecommendedFeedImportStructuredSchema = z
  .object({
    mode: z.literal("structured"),
    region: RegionCodeSchema.optional(),
    post_id: z.string().regex(SAFE_POST_ID_RE).optional(),
    title: z.string().min(1).max(300),
    source_url: z.string().url().max(2048).optional(),
    excerpt: z.string().max(1000).optional(),
    media_kind: RecommendedMediaKindSchema.optional(),
    detected_source_lang: z.string().min(2).max(16).optional(),
    auto_summarize: z.boolean().optional(),
    summary_lang: z.string().min(2).max(16).optional(),
    sort_order: z.number().int().min(0).max(10_000).optional(),
    units: z
      .array(
        z
          .object({
            unit_kind: RecommendedUnitKindSchema,
            author_id: z.string().min(1).max(128),
            parent_id: z.string().max(128).nullable().optional(),
            clean_text: z.string().min(1).max(16_000),
          })
          .strict(),
      )
      .min(1)
      .max(200),
  })
  .strict();

const RecommendedFeedImportBodySchema = z.discriminatedUnion("mode", [
  RecommendedFeedImportUrlSchema,
  RecommendedFeedImportStructuredSchema,
]);

const RecommendedFeedUpdateBodySchema = z
  .object({
    title: z.string().min(1).max(300).optional(),
    excerpt: z.string().max(1000).optional(),
    media_kind: RecommendedMediaKindSchema.optional(),
    detected_source_lang: z.string().min(2).max(16).optional(),
    sort_order: z.number().int().min(0).max(10_000).optional(),
    status: RecommendedFeedStatusSchema.optional(),
    is_sample: z.boolean().optional(),
    publish_at_ms: z.number().int().nonnegative().nullable().optional(),
    expire_at_ms: z.number().int().nonnegative().nullable().optional(),
  })
  .strict();

const RecommendedFeedWarmupBodySchema = z
  .object({
    target_lang: z.string().min(2).max(16).optional(),
    max_chars: z.number().int().min(20).max(2000).optional(),
  })
  .strict();

const RecommendedFeedSummarizeBodySchema = z
  .object({
    summary_lang: z.string().min(2).max(16).optional(),
  })
  .strict();

const RecommendedFeedTakedownBodySchema = z
  .object({
    reason: z.string().trim().min(2).max(500),
  })
  .strict();

const RecommendedFeedDeleteBodySchema = z.object({}).strict();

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

function validatePostIdParam(c: Context<AdminAppEnv>): string | null {
  const postId = c.req.param("post_id") ?? "";
  return SAFE_POST_ID_RE.test(postId) ? postId : null;
}

function extractPostIdFromUpstreamItem(data: unknown, fallbackId: string): string {
  if (isRecordObject(data) && isRecordObject(data.item) && typeof data.item.post_id === "string") {
    return data.item.post_id;
  }
  return fallbackId;
}

function appendRecommendedFeedAudit(
  c: Context<AdminAppEnv>,
  deps: RecommendedFeedProxyDeps,
  params: {
    readonly actionKind: "CHANGE_REQUEST_SUBMIT" | "PUBLIC_CACHE_PURGE";
    readonly targetResourceId: string;
    readonly metadata: Record<string, unknown>;
  },
): void {
  const claims = c.get("adminClaims");
  deps.store.appendAuditLog({
    regionCode: deps.config.serverRegion,
    occurredAtEpochMs: deps.clockEpochMs(),
    actorAdminId: claims.admin_id,
    actorRole: selectActorRole(claims.roles, ["OPERATIONS"]),
    sourceIpMasked: c.get("sourceIpMasked"),
    actionKind: params.actionKind,
    targetResourceId: params.targetResourceId,
    afterSnapshotJson: JSON.stringify(params.metadata),
  });
}

async function parseOptionalStrictJsonBody<TSchema extends z.ZodTypeAny>(
  c: Context<AdminAppEnv>,
  schema: TSchema,
): Promise<{ ok: true; data: z.output<TSchema> } | { ok: false; response: Response }> {
  const rawText = await c.req.text();
  if (rawText.trim().length === 0) {
    const parsedEmpty = schema.safeParse({});
    if (parsedEmpty.success) {
      return { ok: true, data: parsedEmpty.data };
    }
    return {
      ok: false,
      response: jsonAdminError(c, 422, "SCHEMA_INVARIANT_VIOLATION", "Request body is required"),
    };
  }
  let rawBody: unknown;
  try {
    rawBody = JSON.parse(rawText);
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

function registerReadRoutes(app: Hono<AdminAppEnv>, deps: RecommendedFeedProxyDeps): void {
  app.get(
    "/admin/v1/operations/recommended-feed",
    requireAdminRoles(["PM", "OPERATIONS", "APPROVER"]),
    async (c) => {
      const parsedQuery = parseStrictQuery(c, RecommendedFeedListQuerySchema);
      if (!parsedQuery.ok) return parsedQuery.response;
      if (
        parsedQuery.data.region !== undefined &&
        parsedQuery.data.region !== deps.config.serverRegion
      ) {
        return jsonAdminError(
          c,
          403,
          "ADMIN_REGION_MISMATCH",
          `Requested region ${parsedQuery.data.region} does not match locked node region ${deps.config.serverRegion}`,
        );
      }

      const search = new URLSearchParams();
      search.set("region", deps.config.serverRegion);
      if (parsedQuery.data.status !== undefined) {
        search.set("status", parsedQuery.data.status);
      }
      const forwarded = await forwardJsonToBff(c, deps, {
        method: "GET",
        upstreamPath: `/v2/ops/feed/posts?${search.toString()}`,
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
      const postId = validatePostIdParam(c);
      if (postId === null) {
        return jsonAdminError(c, 422, "SCHEMA_INVARIANT_VIOLATION", "Invalid recommended post_id.");
      }
      const forwarded = await forwardJsonToBff(c, deps, {
        method: "GET",
        upstreamPath: `/v2/ops/feed/posts/${encodeURIComponent(postId)}`,
      });
      if (!forwarded.ok) return forwarded.response;
      return c.json(forwarded.data, 200);
    },
  );
}

function registerMutationRoutes(app: Hono<AdminAppEnv>, deps: RecommendedFeedProxyDeps): void {
  const idemGuard = deps.idempotency.createMiddleware();

  app.post(
    "/admin/v1/operations/recommended-feed/import",
    requireAdminRoles(["OPERATIONS"]),
    idemGuard,
    async (c) => {
      const parsed = await parseStrictJsonBody(c, RecommendedFeedImportBodySchema);
      if (!parsed.ok) return parsed.response;
      if (parsed.data.region !== undefined && parsed.data.region !== deps.config.serverRegion) {
        return jsonAdminError(
          c,
          403,
          "ADMIN_REGION_MISMATCH",
          `Import region ${parsed.data.region} does not match locked node region ${deps.config.serverRegion}`,
        );
      }

      const claims = c.get("adminClaims");
      const forwarded = await forwardJsonToBff(c, deps, {
        method: "POST",
        upstreamPath: "/v2/ops/feed/posts/import",
        bodyObj: {
          ...parsed.data,
          region: deps.config.serverRegion,
          updated_by: claims.admin_id,
        },
      });
      if (!forwarded.ok) return forwarded.response;

      const importedPostId = extractPostIdFromUpstreamItem(forwarded.data, "rec_import_new");
      appendRecommendedFeedAudit(c, deps, {
        actionKind: "CHANGE_REQUEST_SUBMIT",
        targetResourceId: importedPostId,
        metadata: {
          operation: "RECOMMENDED_FEED_IMPORT",
          mode: parsed.data.mode,
          region: deps.config.serverRegion,
        },
      });
      return c.json(forwarded.data, 201);
    },
  );

  app.post(
    "/admin/v1/operations/recommended-feed/:post_id/update",
    requireAdminRoles(["OPERATIONS"]),
    idemGuard,
    async (c) => {
      const postId = validatePostIdParam(c);
      if (postId === null) {
        return jsonAdminError(c, 422, "SCHEMA_INVARIANT_VIOLATION", "Invalid recommended post_id.");
      }
      const parsed = await parseStrictJsonBody(c, RecommendedFeedUpdateBodySchema);
      if (!parsed.ok) return parsed.response;

      const claims = c.get("adminClaims");
      const forwarded = await forwardJsonToBff(c, deps, {
        method: "PATCH",
        upstreamPath: `/v2/ops/feed/posts/${encodeURIComponent(postId)}`,
        bodyObj: {
          ...parsed.data,
          updated_by: claims.admin_id,
        },
      });
      if (!forwarded.ok) return forwarded.response;

      appendRecommendedFeedAudit(c, deps, {
        actionKind: "CHANGE_REQUEST_SUBMIT",
        targetResourceId: postId,
        metadata: {
          operation: "RECOMMENDED_FEED_UPDATE",
          updated_fields: Object.keys(parsed.data),
          status: parsed.data.status ?? null,
        },
      });
      return c.json(forwarded.data, 200);
    },
  );

  app.post(
    "/admin/v1/operations/recommended-feed/:post_id/warmup",
    requireAdminRoles(["OPERATIONS"]),
    idemGuard,
    async (c) => {
      const postId = validatePostIdParam(c);
      if (postId === null) {
        return jsonAdminError(c, 422, "SCHEMA_INVARIANT_VIOLATION", "Invalid recommended post_id.");
      }
      const parsed = await parseOptionalStrictJsonBody(c, RecommendedFeedWarmupBodySchema);
      if (!parsed.ok) return parsed.response;

      const claims = c.get("adminClaims");
      const forwarded = await forwardJsonToBff(c, deps, {
        method: "POST",
        upstreamPath: `/v2/ops/feed/posts/${encodeURIComponent(postId)}/warmup`,
        bodyObj: {
          ...parsed.data,
          updated_by: claims.admin_id,
        },
      });
      if (!forwarded.ok) return forwarded.response;

      appendRecommendedFeedAudit(c, deps, {
        actionKind: "CHANGE_REQUEST_SUBMIT",
        targetResourceId: postId,
        metadata: {
          operation: "RECOMMENDED_FEED_WARMUP",
          target_lang: parsed.data.target_lang ?? "default",
          max_chars: parsed.data.max_chars ?? 200,
        },
      });
      return c.json(forwarded.data, 200);
    },
  );

  app.post(
    "/admin/v1/operations/recommended-feed/:post_id/summarize",
    requireAdminRoles(["OPERATIONS"]),
    idemGuard,
    async (c) => {
      const postId = validatePostIdParam(c);
      if (postId === null) {
        return jsonAdminError(c, 422, "SCHEMA_INVARIANT_VIOLATION", "Invalid recommended post_id.");
      }
      const parsed = await parseOptionalStrictJsonBody(c, RecommendedFeedSummarizeBodySchema);
      if (!parsed.ok) return parsed.response;

      const claims = c.get("adminClaims");
      const forwarded = await forwardJsonToBff(c, deps, {
        method: "POST",
        upstreamPath: `/v2/ops/feed/posts/${encodeURIComponent(postId)}/summarize`,
        bodyObj: {
          ...parsed.data,
          updated_by: claims.admin_id,
        },
      });
      if (!forwarded.ok) return forwarded.response;

      appendRecommendedFeedAudit(c, deps, {
        actionKind: "CHANGE_REQUEST_SUBMIT",
        targetResourceId: postId,
        metadata: {
          operation: "RECOMMENDED_FEED_SUMMARIZE",
          summary_lang: parsed.data.summary_lang ?? "default",
        },
      });
      return c.json(forwarded.data, 200);
    },
  );

  app.post(
    "/admin/v1/operations/recommended-feed/:post_id/takedown",
    requireAdminRoles(["OPERATIONS"]),
    idemGuard,
    async (c) => {
      const postId = validatePostIdParam(c);
      if (postId === null) {
        return jsonAdminError(c, 422, "SCHEMA_INVARIANT_VIOLATION", "Invalid recommended post_id.");
      }
      const parsed = await parseStrictJsonBody(c, RecommendedFeedTakedownBodySchema);
      if (!parsed.ok) return parsed.response;

      const claims = c.get("adminClaims");
      const forwarded = await forwardJsonToBff(c, deps, {
        method: "POST",
        upstreamPath: `/v2/ops/feed/posts/${encodeURIComponent(postId)}/takedown`,
        bodyObj: {
          reason: parsed.data.reason,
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

      appendRecommendedFeedAudit(c, deps, {
        actionKind: "PUBLIC_CACHE_PURGE",
        targetResourceId: postId,
        metadata: {
          operation: "RECOMMENDED_FEED_TAKEDOWN",
          post_id: postId,
          removed_cache_entries: removedCount,
          freed_bytes: freedBytes,
        },
      });
      return c.json(forwarded.data, 200);
    },
  );

  app.post(
    "/admin/v1/operations/recommended-feed/:post_id/delete",
    requireAdminRoles(["OPERATIONS"]),
    idemGuard,
    async (c) => {
      const postId = validatePostIdParam(c);
      if (postId === null) {
        return jsonAdminError(c, 422, "SCHEMA_INVARIANT_VIOLATION", "Invalid recommended post_id.");
      }
      const parsed = await parseOptionalStrictJsonBody(c, RecommendedFeedDeleteBodySchema);
      if (!parsed.ok) return parsed.response;

      const forwarded = await forwardJsonToBff(c, deps, {
        method: "DELETE",
        upstreamPath: `/v2/ops/feed/posts/${encodeURIComponent(postId)}`,
      });
      if (!forwarded.ok) return forwarded.response;

      const removedCount =
        isRecordObject(forwarded.data) && typeof forwarded.data.removed_cache_entries === "number"
          ? forwarded.data.removed_cache_entries
          : 0;
      appendRecommendedFeedAudit(c, deps, {
        actionKind: "PUBLIC_CACHE_PURGE",
        targetResourceId: postId,
        metadata: {
          operation: "RECOMMENDED_FEED_DELETE",
          post_id: postId,
          removed_cache_entries: removedCount,
        },
      });
      return c.json(forwarded.data, 200);
    },
  );
}

export function registerRecommendedFeedProxyRoutes(
  app: Hono<AdminAppEnv>,
  deps: RecommendedFeedProxyDeps,
): void {
  registerReadRoutes(app, deps);
  registerMutationRoutes(app, deps);
}
