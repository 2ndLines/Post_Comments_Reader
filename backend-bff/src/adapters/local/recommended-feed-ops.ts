import crypto from "node:crypto";
import type { Context, Hono } from "hono";
import { type BffError, RegionCodeSchema } from "../../domain/contracts";
import type { RuntimeParams } from "../../domain/runtime-params";
import { extractSanitizedTraceId } from "../../pipeline/security-gate";
import type { TtsProviderPort } from "../../ports";
import type { DiskBackedDualDomainAudioCache } from "./disk-dual-domain-cache";
import { parseUserPostSource } from "./post-link-parser";
import {
  ImportRecommendedFeedRequestSchema,
  type PersistentRecommendedFeedStore,
  RecommendedFeedStatusSchema,
  TakedownRecommendedFeedRequestSchema,
  UpdateRecommendedFeedRequestSchema,
  WarmupRecommendedFeedRequestSchema,
  warmupRecommendedPostAudio,
} from "./recommended-feed";

export interface RecommendedFeedOpsDeps {
  readonly feedStore: PersistentRecommendedFeedStore;
  readonly diskAudioCache: DiskBackedDualDomainAudioCache;
  readonly runtimeParams: RuntimeParams;
  readonly fetchImpl: typeof fetch;
  readonly nowEpochMs: () => number;
  readonly warmupTtsProvider?: TtsProviderPort;
}

function resolveOpsTraceId(c: Context): string {
  const header = c.req.header("X-Trace-ID");
  if (header && header.trim().length > 0) {
    return extractSanitizedTraceId(header);
  }
  return `trc_feed_${crypto.randomBytes(6).toString("hex")}`;
}

function respondError(c: Context, err: BffError): Response {
  return c.json(
    {
      error_code: err.error_code,
      message: err.message,
      trace_id: err.trace_id,
    },
    err.status,
  );
}

async function parseJsonBodyOrNull(c: Context): Promise<unknown> {
  try {
    return (await c.req.json()) as unknown;
  } catch {
    return null;
  }
}

async function importFromUrlMode(
  c: Context,
  input: Extract<import("zod").infer<typeof ImportRecommendedFeedRequestSchema>, { mode: "url" }>,
  deps: RecommendedFeedOpsDeps,
  traceId: string,
): Promise<Response> {
  const nowMs = deps.nowEpochMs();
  const parsedUrlResult = await parseUserPostSource({
    post: {
      post_id: `import_tmp_${crypto.randomBytes(4).toString("hex")}`,
      title: input.title?.trim() ?? "",
      source_url: input.source_url,
      source_domain: "",
      cache_domain: "PUBLIC",
      status: "LINK_ADDED",
      created_at_ms: nowMs,
      updated_at_ms: nowMs,
      expires_at_ms: nowMs + 168 * 3600_000,
      script_lines: [],
      audio_slices: [],
      parsed_units: [],
      parsed_summary: null,
    },
    fetchImpl: deps.fetchImpl,
    nowMs,
    traceId,
  });
  if (!parsedUrlResult.ok) {
    return respondError(c, parsedUrlResult.error);
  }

  const created = deps.feedStore.importDraftFromParsedPayload({
    parsed: parsedUrlResult.value,
    region: input.region,
    sourceUrl: input.source_url,
    ...(input.title ? { titleOverride: input.title } : {}),
    ...(input.excerpt ? { excerptOverride: input.excerpt } : {}),
    mediaKind: input.media_kind,
    ...(input.detected_source_lang ? { detectedSourceLang: input.detected_source_lang } : {}),
    sortOrder: input.sort_order,
    publishAtMs: input.publish_at_ms ?? null,
    expireAtMs: input.expire_at_ms ?? null,
    updatedBy: input.updated_by,
    traceId,
  });
  if (!created.ok) {
    return respondError(c, created.error);
  }
  return c.json({ item: created.value }, 201);
}

async function handleImportFeedPost(c: Context, deps: RecommendedFeedOpsDeps): Promise<Response> {
  const traceId = resolveOpsTraceId(c);
  const rawBody = await parseJsonBodyOrNull(c);
  const parsedBody = ImportRecommendedFeedRequestSchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return respondError(c, {
      status: 400,
      error_code: "INVALID_FEED_IMPORT_PAYLOAD",
      message: parsedBody.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      trace_id: traceId,
    });
  }

  const input = parsedBody.data;
  if (input.mode === "url") {
    return importFromUrlMode(c, input, deps, traceId);
  }

  const res = deps.feedStore.importDraftFromStructured({
    ...(input.post_id ? { postId: input.post_id } : {}),
    region: input.region,
    title: input.title,
    sourceUrl: input.source_url,
    ...(input.excerpt ? { excerpt: input.excerpt } : {}),
    mediaKind: input.media_kind,
    detectedSourceLang: input.detected_source_lang,
    sortOrder: input.sort_order,
    publishAtMs: input.publish_at_ms ?? null,
    expireAtMs: input.expire_at_ms ?? null,
    updatedBy: input.updated_by,
    units: input.units,
    traceId,
  });
  if (!res.ok) {
    return respondError(c, res.error);
  }
  return c.json({ item: res.value }, 201);
}

async function handleUpdateFeedPost(c: Context, deps: RecommendedFeedOpsDeps): Promise<Response> {
  const traceId = resolveOpsTraceId(c);
  const postId = c.req.param("postId") ?? "";
  const rawBody = await parseJsonBodyOrNull(c);
  const parsedBody = UpdateRecommendedFeedRequestSchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return respondError(c, {
      status: 400,
      error_code: "INVALID_FEED_UPDATE_PAYLOAD",
      message: parsedBody.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      trace_id: traceId,
    });
  }
  const res = deps.feedStore.updatePostMetadata(postId, parsedBody.data, traceId);
  if (!res.ok) {
    return respondError(c, res.error);
  }
  return c.json({ item: res.value }, 200);
}

async function handleWarmupFeedPost(c: Context, deps: RecommendedFeedOpsDeps): Promise<Response> {
  const traceId = resolveOpsTraceId(c);
  const postId = c.req.param("postId") ?? "";
  const existing = deps.feedStore.getAdminPost(postId);
  if (!existing) {
    return respondError(c, {
      status: 404,
      error_code: "FEED_POST_NOT_FOUND",
      message: `Feed post '${postId}' was not found.`,
      trace_id: traceId,
    });
  }

  const rawBody = (await parseJsonBodyOrNull(c)) ?? {};
  const parsedBody = WarmupRecommendedFeedRequestSchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return respondError(c, {
      status: 400,
      error_code: "INVALID_WARMUP_PAYLOAD",
      message: parsedBody.error.issues.map((i) => i.message).join("; "),
      trace_id: traceId,
    });
  }

  const warmup = await warmupRecommendedPostAudio({
    record: existing,
    ...(parsedBody.data.target_lang ? { targetLang: parsedBody.data.target_lang } : {}),
    diskAudioCache: deps.diskAudioCache,
    ...(deps.warmupTtsProvider ? { ttsProvider: deps.warmupTtsProvider } : {}),
    tSilMaxMs: deps.runtimeParams.synthesis.t_sil_max_ms,
    targetLoudnessLufs: deps.runtimeParams.synthesis.target_loudness_lufs,
    maxTruePeakDbtp: deps.runtimeParams.synthesis.max_true_peak_dbtp,
    nowEpochMs: deps.nowEpochMs,
  });

  const updated = deps.feedStore.recordWarmupResult(
    postId,
    warmup,
    parsedBody.data.updated_by?.trim() || "ops_warmup",
  );
  return c.json({ item: updated ?? existing, audio_warmup: warmup }, 200);
}

async function handleTakedownFeedPost(c: Context, deps: RecommendedFeedOpsDeps): Promise<Response> {
  const traceId = resolveOpsTraceId(c);
  const postId = c.req.param("postId") ?? "";
  const rawBody = await parseJsonBodyOrNull(c);
  const parsedBody = TakedownRecommendedFeedRequestSchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return respondError(c, {
      status: 400,
      error_code: "INVALID_TAKEDOWN_PAYLOAD",
      message: parsedBody.error.issues.map((i) => i.message).join("; "),
      trace_id: traceId,
    });
  }

  const res = deps.feedStore.emergencyTakeDown(postId, {
    reason: parsedBody.data.reason,
    updatedBy: parsedBody.data.updated_by?.trim() || "ops_emergency",
    traceId,
  });
  if (!res.ok) {
    return respondError(c, res.error);
  }

  const purged = deps.diskAudioCache.removePublicSlices(res.value.purged_cache_keys);
  return c.json(
    {
      item: res.value.record,
      purged_cache_keys: res.value.purged_cache_keys,
      removed_cache_entries: purged.removed_count,
      freed_bytes: purged.freed_bytes,
    },
    200,
  );
}

export function registerRecommendedFeedOpsRoutes(app: Hono, deps: RecommendedFeedOpsDeps): void {
  app.get("/v2/ops/feed/posts", (c) => {
    const regionQuery = RegionCodeSchema.safeParse(c.req.query("region"));
    const statusQuery = RecommendedFeedStatusSchema.safeParse(c.req.query("status"));
    const items = deps.feedStore.listAdminPosts({
      ...(regionQuery.success ? { region: regionQuery.data } : {}),
      ...(statusQuery.success ? { status: statusQuery.data } : {}),
    });
    const allForRegion = deps.feedStore.listAdminPosts(
      regionQuery.success ? { region: regionQuery.data } : undefined,
    );
    return c.json(
      {
        items,
        summary: {
          total_count: allForRegion.length,
          published_count: allForRegion.filter((item) => item.status === "PUBLISHED").length,
          draft_count: allForRegion.filter((item) => item.status === "DRAFT").length,
          archived_count: allForRegion.filter((item) => item.status === "ARCHIVED").length,
          warmed_count: allForRegion.filter((item) => item.audio_warmup.status === "WARMED").length,
          sample_pinned_post_id: allForRegion.find((item) => item.is_sample)?.post_id ?? null,
        },
      },
      200,
    );
  });

  app.get("/v2/ops/feed/posts/:postId", (c) => {
    const traceId = resolveOpsTraceId(c);
    const postId = c.req.param("postId") ?? "";
    const item = deps.feedStore.getAdminPost(postId);
    if (!item) {
      return respondError(c, {
        status: 404,
        error_code: "FEED_POST_NOT_FOUND",
        message: `Feed post '${postId}' was not found.`,
        trace_id: traceId,
      });
    }
    return c.json({ item }, 200);
  });

  app.post("/v2/ops/feed/posts/import", (c) => handleImportFeedPost(c, deps));
  app.patch("/v2/ops/feed/posts/:postId", (c) => handleUpdateFeedPost(c, deps));
  app.post("/v2/ops/feed/posts/:postId/warmup", (c) => handleWarmupFeedPost(c, deps));
  app.post("/v2/ops/feed/posts/:postId/takedown", (c) => handleTakedownFeedPost(c, deps));
}
