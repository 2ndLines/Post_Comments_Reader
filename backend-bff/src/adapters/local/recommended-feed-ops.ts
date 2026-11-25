import crypto from "node:crypto";
import type { Context, Hono } from "hono";
import { type BffError, RegionCodeSchema } from "../../domain/contracts";
import type { RuntimeParams } from "../../domain/runtime-params";
import { extractSanitizedTraceId } from "../../pipeline/security-gate";
import type { StandardLlmGatewayPort, TtsProviderPort } from "../../ports";
import { generateFeedCardSummaryViaLlm } from "../cloud/standard-llm-client";
import type { DiskBackedDualDomainAudioCache } from "./disk-dual-domain-cache";
import { detectUnitsLanguagesViaLocalService } from "./local-language-detector";
import type {
  PersistentRoutingPolicyStore,
  PersistentTtsVendorStore,
} from "./persistent-tts-store";
import { parseUserPostSource } from "./post-link-parser";
import {
  ImportRecommendedFeedRequestSchema,
  type PersistentRecommendedFeedStore,
  type RecommendedFeedRecord,
  RecommendedFeedStatusSchema,
  SummarizeRecommendedFeedRequestSchema,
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
  readonly llmGateway: StandardLlmGatewayPort;
  readonly orchestratorUrl?: string;
  readonly ttsVendorStore?: PersistentTtsVendorStore;
  readonly routingPolicyStore?: PersistentRoutingPolicyStore;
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

function hasNonWhitespaceText(value: string): boolean {
  return value.replace(/(?:\s|\u200B|\u200C|\u200D|\uFEFF)+/g, "").length > 0;
}

async function parseJsonBodyOrNull(c: Context): Promise<unknown> {
  try {
    return (await c.req.json()) as unknown;
  } catch {
    return null;
  }
}

async function maybeAutoSummarizeImportedRecord(params: {
  readonly record: RecommendedFeedRecord;
  readonly autoSummarize: boolean;
  readonly explicitTitleProvided: boolean;
  readonly explicitExcerptProvided: boolean;
  readonly summaryLang?: string;
  readonly updatedBy: string;
  readonly deps: RecommendedFeedOpsDeps;
  readonly traceId: string;
}): Promise<RecommendedFeedRecord> {
  if (!params.autoSummarize || (params.explicitTitleProvided && params.explicitExcerptProvided)) {
    const manualMeta = {
      source: "manual" as const,
      provider_id: null,
      model_id: null,
      route_reason: "explicit_editor_input",
      fallback_used: false,
      generated_at_ms: params.deps.nowEpochMs(),
    };
    const applied = params.deps.feedStore.applySummaryMetadata(params.record.post_id, {
      summaryMeta: manualMeta,
      updatedBy: params.updatedBy,
      traceId: params.traceId,
    });
    return applied.ok ? applied.value : params.record;
  }

  const llmResult = await generateFeedCardSummaryViaLlm({
    llmGateway: params.deps.llmGateway,
    regionCode: params.record.region,
    postId: params.record.post_id,
    sourceDomain: params.record.card.source_domain,
    fallbackTitle: params.record.card.title,
    detectedSourceLang: params.record.card.detected_source_lang,
    ...(params.summaryLang ? { summaryLang: params.summaryLang } : {}),
    units: params.record.canonical.units,
    traceId: params.traceId,
  });

  if (!llmResult.ok) {
    const fallbackApplied = params.deps.feedStore.applySummaryMetadata(params.record.post_id, {
      summaryMeta: {
        source: "fallback_excerpt",
        provider_id: null,
        model_id: null,
        route_reason: llmResult.error.error_code,
        fallback_used: true,
        generated_at_ms: params.deps.nowEpochMs(),
      },
      updatedBy: params.updatedBy,
      traceId: params.traceId,
    });
    return fallbackApplied.ok ? fallbackApplied.value : params.record;
  }

  const applied = params.deps.feedStore.applySummaryMetadata(params.record.post_id, {
    ...(params.explicitTitleProvided ? {} : { title: llmResult.value.title }),
    ...(params.explicitExcerptProvided ? {} : { excerpt: llmResult.value.excerpt }),
    summaryMeta: {
      source: "llm",
      provider_id: llmResult.value.provider_id,
      model_id: llmResult.value.model_id,
      route_reason: llmResult.value.route_reason,
      fallback_used: llmResult.value.fallback_used,
      generated_at_ms: params.deps.nowEpochMs(),
    },
    updatedBy: params.updatedBy,
    traceId: params.traceId,
  });
  return applied.ok ? applied.value : params.record;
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

  const lid = await detectUnitsLanguagesViaLocalService({
    orchestratorUrl: deps.orchestratorUrl,
    fetchImpl: deps.fetchImpl,
    units: parsedUrlResult.value.units.map((u, idx) => ({
      unit_id: u.unit_id || `idx_${idx}`,
      unit_kind: u.unit_kind,
      text: u.clean_text,
    })),
    fallbackLang: input.detected_source_lang ?? "en-US",
  });

  const created = deps.feedStore.importDraftFromParsedPayload({
    parsed: parsedUrlResult.value,
    region: input.region,
    sourceUrl: input.source_url,
    ...(input.title ? { titleOverride: input.title } : {}),
    ...(input.excerpt ? { excerptOverride: input.excerpt } : {}),
    mediaKind: input.media_kind ?? parsedUrlResult.value.detected_media_kind ?? "NONE",
    detectedSourceLang: input.detected_source_lang ?? lid.primaryLang,
    unitLanguages: lid.unitLanguages,
    sortOrder: input.sort_order,
    publishAtMs: input.publish_at_ms ?? null,
    expireAtMs: input.expire_at_ms ?? null,
    updatedBy: input.updated_by,
    traceId,
  });
  if (!created.ok) {
    return respondError(c, created.error);
  }

  const finalRecord = await maybeAutoSummarizeImportedRecord({
    record: created.value,
    autoSummarize: input.auto_summarize,
    explicitTitleProvided: Boolean(input.title?.trim()),
    explicitExcerptProvided: Boolean(input.excerpt?.trim()),
    ...(input.summary_lang ? { summaryLang: input.summary_lang } : {}),
    updatedBy: input.updated_by,
    deps,
    traceId,
  });
  return c.json({ item: finalRecord }, 201);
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

  const lid = await detectUnitsLanguagesViaLocalService({
    orchestratorUrl: deps.orchestratorUrl,
    fetchImpl: deps.fetchImpl,
    units: input.units.map((u, idx) => ({
      unit_id: u.unit_id?.trim() || `idx_${idx}`,
      unit_kind: u.unit_kind,
      text: u.clean_text,
    })),
    fallbackLang: input.detected_source_lang ?? "en-US",
  });

  const res = deps.feedStore.importDraftFromStructured({
    ...(input.post_id ? { postId: input.post_id } : {}),
    region: input.region,
    title: input.title,
    ...(input.source_url ? { sourceUrl: input.source_url } : {}),
    ...(input.excerpt ? { excerpt: input.excerpt } : {}),
    mediaKind: input.media_kind ?? "NONE",
    detectedSourceLang: input.detected_source_lang ?? lid.primaryLang,
    unitLanguages: lid.unitLanguages,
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

  const finalRecord = await maybeAutoSummarizeImportedRecord({
    record: res.value,
    autoSummarize: input.auto_summarize,
    explicitTitleProvided: true,
    explicitExcerptProvided: Boolean(input.excerpt?.trim()),
    ...(input.summary_lang ? { summaryLang: input.summary_lang } : {}),
    updatedBy: input.updated_by,
    deps,
    traceId,
  });
  return c.json({ item: finalRecord }, 201);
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

async function handleSummarizeFeedPost(
  c: Context,
  deps: RecommendedFeedOpsDeps,
): Promise<Response> {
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
  const parsedBody = SummarizeRecommendedFeedRequestSchema.safeParse(rawBody);
  if (!parsedBody.success) {
    return respondError(c, {
      status: 400,
      error_code: "INVALID_SUMMARIZE_PAYLOAD",
      message: parsedBody.error.issues.map((i) => i.message).join("; "),
      trace_id: traceId,
    });
  }

  const llmResult = await generateFeedCardSummaryViaLlm({
    llmGateway: deps.llmGateway,
    regionCode: existing.region,
    postId: existing.post_id,
    sourceDomain: existing.card.source_domain,
    fallbackTitle: existing.card.title,
    detectedSourceLang: existing.card.detected_source_lang,
    ...(parsedBody.data.summary_lang ? { summaryLang: parsedBody.data.summary_lang } : {}),
    units: existing.canonical.units,
    traceId,
  });
  if (!llmResult.ok) {
    return respondError(c, llmResult.error);
  }

  const hasExistingTitle = hasNonWhitespaceText(existing.card.title);
  const applied = deps.feedStore.applySummaryMetadata(postId, {
    ...(hasExistingTitle ? {} : { title: llmResult.value.title }),
    excerpt: llmResult.value.excerpt,
    summaryMeta: {
      source: "llm",
      provider_id: llmResult.value.provider_id,
      model_id: llmResult.value.model_id,
      route_reason: llmResult.value.route_reason,
      fallback_used: llmResult.value.fallback_used,
      generated_at_ms: deps.nowEpochMs(),
    },
    updatedBy: parsedBody.data.updated_by?.trim() || "ops_summarize",
    traceId,
  });
  if (!applied.ok) {
    return respondError(c, applied.error);
  }
  return c.json({ item: applied.value, summary_meta: applied.value.summary_meta }, 200);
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

  const effectiveMaxChars =
    parsedBody.data.max_chars !== undefined
      ? deps.feedStore.setDefaultWarmupMaxChars(parsedBody.data.max_chars)
      : deps.feedStore.getDefaultWarmupMaxChars();
  const cloudVendors = deps.ttsVendorStore
    ? await deps.ttsVendorStore.buildRuntimeCloudVendors(existing.region)
    : undefined;
  const usdToCnyRate = deps.routingPolicyStore?.getPolicy().usd_to_cny_rate;

  const warmup = await warmupRecommendedPostAudio({
    record: existing,
    ...(parsedBody.data.target_lang ? { targetLang: parsedBody.data.target_lang } : {}),
    maxChars: effectiveMaxChars,
    diskAudioCache: deps.diskAudioCache,
    ...(deps.warmupTtsProvider ? { ttsProvider: deps.warmupTtsProvider } : {}),
    ...(cloudVendors ? { cloudVendors } : {}),
    ...(usdToCnyRate !== undefined ? { usdToCnyRate } : {}),
    fetchImpl: deps.fetchImpl,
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

function handleDeleteFeedPost(c: Context, deps: RecommendedFeedOpsDeps): Response {
  const traceId = resolveOpsTraceId(c);
  const postId = c.req.param("postId") ?? "";
  const res = deps.feedStore.deletePost(postId, traceId);
  if (!res.ok) {
    return respondError(c, res.error);
  }
  const purged = deps.diskAudioCache.removePublicSlices(res.value.purged_cache_keys);
  return c.json(
    {
      deleted: true,
      post_id: res.value.post_id,
      removed_cache_entries: purged.removed_count,
      freed_bytes: purged.freed_bytes,
    },
    200,
  );
}

async function backfillMissingUnitLanguagesForList(
  deps: RecommendedFeedOpsDeps,
  region?: import("../../domain/contracts").RegionCode,
): Promise<void> {
  const summaries = deps.feedStore.listAdminPosts(region ? { region } : undefined);
  for (const summary of summaries) {
    const full = deps.feedStore.getAdminPost(summary.post_id);
    if (!full) continue;
    const missing = full.canonical.units.some((u) => !full.unit_languages?.[u.unit_id]);
    if (!missing) continue;
    const lid = await detectUnitsLanguagesViaLocalService({
      orchestratorUrl: deps.orchestratorUrl,
      fetchImpl: deps.fetchImpl,
      units: full.canonical.units.map((u) => ({
        unit_id: u.unit_id,
        unit_kind: u.unit_kind,
        text: u.clean_text,
      })),
      fallbackLang: full.card.detected_source_lang || "en-US",
    });
    deps.feedStore.updateUnitLanguages(full.post_id, lid.unitLanguages, lid.primaryLang);
  }
}

export function registerRecommendedFeedOpsRoutes(app: Hono, deps: RecommendedFeedOpsDeps): void {
  app.get("/v2/ops/feed/posts", async (c) => {
    const regionQuery = RegionCodeSchema.safeParse(c.req.query("region"));
    const statusQuery = RecommendedFeedStatusSchema.safeParse(c.req.query("status"));
    await backfillMissingUnitLanguagesForList(
      deps,
      regionQuery.success ? regionQuery.data : undefined,
    );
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
          default_warmup_max_chars: deps.feedStore.getDefaultWarmupMaxChars(),
        },
      },
      200,
    );
  });

  app.get("/v2/ops/feed/posts/:postId", async (c) => {
    const traceId = resolveOpsTraceId(c);
    const postId = c.req.param("postId") ?? "";
    let item = deps.feedStore.getAdminPost(postId);
    if (!item) {
      return respondError(c, {
        status: 404,
        error_code: "FEED_POST_NOT_FOUND",
        message: `Feed post '${postId}' was not found.`,
        trace_id: traceId,
      });
    }
    const missingUnitLang = item.canonical.units.some((u) => !item?.unit_languages?.[u.unit_id]);
    if (missingUnitLang) {
      const lid = await detectUnitsLanguagesViaLocalService({
        orchestratorUrl: deps.orchestratorUrl,
        fetchImpl: deps.fetchImpl,
        units: item.canonical.units.map((u) => ({
          unit_id: u.unit_id,
          unit_kind: u.unit_kind,
          text: u.clean_text,
        })),
        fallbackLang: item.card.detected_source_lang || "en-US",
      });
      item = deps.feedStore.updateUnitLanguages(postId, lid.unitLanguages, lid.primaryLang) ?? item;
    }
    return c.json({ item }, 200);
  });

  app.post("/v2/ops/feed/posts/import", (c) => handleImportFeedPost(c, deps));
  app.patch("/v2/ops/feed/posts/:postId", (c) => handleUpdateFeedPost(c, deps));
  app.post("/v2/ops/feed/posts/:postId/summarize", (c) => handleSummarizeFeedPost(c, deps));
  app.post("/v2/ops/feed/posts/:postId/warmup", (c) => handleWarmupFeedPost(c, deps));
  app.post("/v2/ops/feed/posts/:postId/takedown", (c) => handleTakedownFeedPost(c, deps));
  app.delete("/v2/ops/feed/posts/:postId", (c) => handleDeleteFeedPost(c, deps));
}
