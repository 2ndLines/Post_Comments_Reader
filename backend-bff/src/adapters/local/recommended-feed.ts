import crypto from "node:crypto";
import path from "node:path";
import { z } from "zod";
import {
  type BffError,
  type CacheDomain,
  type CanonicalUnit,
  type RegionCode,
  RegionCodeSchema,
  type Result,
  type TargetLanguageCode,
  TargetLanguageSchema,
} from "../../domain/contracts";
import { computeUnitSha256, sha256HexSync } from "../../domain/sha256";
import { sanitizeTtsInputText } from "../../domain/tts-sanitizer";
import type { TtsProviderPort } from "../../ports";
import {
  type CloudTtsVendorConfig,
  SessionTtsIntelligentRouter,
  resolveVendorVoiceId,
} from "../cloud/multi-vendor-tts";
import type { DiskBackedDualDomainAudioCache } from "./disk-dual-domain-cache";
import { computePublicAudioCacheKey } from "./dual-domain-cache";
import { readJsonFileOrNullSync, writeSecureJsonFileSync } from "./json-file-store";
import { detectUnitsLanguagesFallback } from "./local-language-detector";
import { DeterministicWavTtsProvider } from "./macos-say-tts";
import { type ParsedPostPayload, isPrivateOrBlockedHost } from "./post-link-parser";

export const FeedLanguageTagSchema = z
  .string()
  .trim()
  .regex(/^[a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/);

export type RecommendedMediaKind = "NONE" | "IMAGE" | "VIDEO";
export type RecommendedFeedStatus = "DRAFT" | "PUBLISHED" | "ARCHIVED";

export const RecommendedMediaKindSchema = z.enum(["NONE", "IMAGE", "VIDEO"]);
export const RecommendedFeedStatusSchema = z.enum(["DRAFT", "PUBLISHED", "ARCHIVED"]);

export interface RecommendedFeedItem {
  readonly post_id: string;
  readonly title: string;
  readonly source_domain: string;
  readonly source_url: string;
  readonly excerpt: string;
  readonly media_kind: RecommendedMediaKind;
  readonly is_sample: boolean;
  readonly is_favorite: boolean;
  readonly detected_source_lang: string;
}

export interface CanonicalRecommendedPost {
  readonly post_id: string;
  readonly source_url: string;
  readonly source_domain: string;
  readonly client_cache_domain: CacheDomain;
  readonly detected_source_lang: string;
  readonly video_chapter: {
    readonly has_video: boolean;
    readonly video_chapter_mode: "NONE" | "SKIP_BGM" | "NATIVE_TRACK" | "LOCAL_ASR_TRANSLATE";
    readonly detected_audio_lang: string | null;
  };
  readonly units: readonly CanonicalUnit[];
}

export const DEFAULT_WARMUP_MAX_CHARS = 200;
export const MIN_WARMUP_MAX_CHARS = 20;
export const MAX_WARMUP_MAX_CHARS = 2000;

export interface RecommendedWarmupSlice {
  readonly utterance_id: string;
  readonly unit_id: string;
  readonly unit_kind: CanonicalUnit["unit_kind"];
  readonly detected_lang?: string;
  readonly provider_used?: string;
  readonly char_count?: number;
  readonly truncated?: boolean;
  readonly voice_slot: string;
  readonly cache_key: string;
  readonly preview_url: string;
  readonly duration_ms: number;
  readonly cache_hit: boolean;
}

export interface RecommendedAudioWarmupState {
  readonly status: "NOT_WARMED" | "WARMED";
  readonly warmed_at_ms: number | null;
  readonly target_lang: string | null;
  readonly max_chars?: number;
  readonly char_count?: number;
  readonly truncated?: boolean;
  readonly slice_count: number;
  readonly total_duration_ms: number;
  readonly cache_keys: readonly string[];
  readonly preview_slices: readonly RecommendedWarmupSlice[];
}

export interface RecommendedSummaryMeta {
  readonly source: "llm" | "manual" | "fallback_excerpt";
  readonly provider_id: string | null;
  readonly model_id: string | null;
  readonly route_reason: string | null;
  readonly fallback_used: boolean;
  readonly generated_at_ms: number | null;
}

export interface RecommendedFeedRecord {
  readonly post_id: string;
  readonly region: RegionCode;
  readonly status: RecommendedFeedStatus;
  readonly sort_order: number;
  readonly is_sample: boolean;
  readonly publish_at_ms: number | null;
  readonly expire_at_ms: number | null;
  readonly takedown_reason: string | null;
  readonly card: RecommendedFeedItem;
  readonly canonical: CanonicalRecommendedPost;
  readonly unit_languages?: Readonly<Record<string, string>>;
  readonly audio_warmup: RecommendedAudioWarmupState;
  readonly summary_meta?: RecommendedSummaryMeta;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
  readonly updated_by: string;
}

export interface RecommendedFeedAdminSummary {
  readonly post_id: string;
  readonly region: RegionCode;
  readonly status: RecommendedFeedStatus;
  readonly sort_order: number;
  readonly is_sample: boolean;
  readonly publish_at_ms: number | null;
  readonly expire_at_ms: number | null;
  readonly takedown_reason: string | null;
  readonly card: RecommendedFeedItem;
  readonly unit_languages?: Readonly<Record<string, string>>;
  readonly unit_count: number;
  readonly post_body_count: number;
  readonly comment_count: number;
  readonly audio_warmup: RecommendedAudioWarmupState;
  readonly summary_meta?: RecommendedSummaryMeta;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
  readonly updated_by: string;
}

export interface PublishedFeedPage {
  readonly items: readonly RecommendedFeedItem[];
  readonly next_cursor: string | null;
  readonly has_more: boolean;
  readonly etag: string;
  readonly fallback_used: boolean;
}

export const StructuredImportUnitSchema = z
  .object({
    unit_id: z.string().min(1).max(128).optional(),
    unit_kind: z.enum(["POST_BODY", "VIDEO_TRANSCRIPT", "COMMENT"]),
    author_id: z.string().min(1).max(128),
    is_anonymous: z.boolean().optional(),
    parent_id: z.string().min(1).max(128).nullable().optional(),
    clean_text: z.string().min(1).max(16_384),
    published_offset_hours: z.number().min(0).max(87_600).optional(),
  })
  .strict();

export const ImportRecommendedFeedRequestSchema = z.discriminatedUnion("mode", [
  z
    .object({
      mode: z.literal("url"),
      region: RegionCodeSchema.default("Global-Region"),
      source_url: z.string().min(8).max(2048),
      title: z.string().min(1).max(240).optional(),
      excerpt: z.string().min(1).max(600).optional(),
      media_kind: RecommendedMediaKindSchema.optional(),
      detected_source_lang: FeedLanguageTagSchema.optional(),
      auto_summarize: z.boolean().default(true),
      summary_lang: TargetLanguageSchema.optional(),
      sort_order: z.number().int().min(0).max(10_000).default(100),
      publish_at_ms: z.number().int().min(0).nullable().optional(),
      expire_at_ms: z.number().int().min(0).nullable().optional(),
      updated_by: z.string().min(1).max(128).default("ops_editor"),
    })
    .strict(),
  z
    .object({
      mode: z.literal("structured"),
      region: RegionCodeSchema.default("Global-Region"),
      post_id: z
        .string()
        .regex(/^[a-zA-Z0-9_-]{4,96}$/)
        .optional(),
      title: z.string().min(1).max(240),
      source_url: z.string().min(8).max(2048).optional(),
      excerpt: z.string().min(1).max(600).optional(),
      media_kind: RecommendedMediaKindSchema.optional(),
      detected_source_lang: FeedLanguageTagSchema.optional(),
      auto_summarize: z.boolean().default(true),
      summary_lang: TargetLanguageSchema.optional(),
      sort_order: z.number().int().min(0).max(10_000).default(100),
      publish_at_ms: z.number().int().min(0).nullable().optional(),
      expire_at_ms: z.number().int().min(0).nullable().optional(),
      updated_by: z.string().min(1).max(128).default("ops_editor"),
      units: z.array(StructuredImportUnitSchema).min(1).max(80),
    })
    .strict(),
]);

export const UpdateRecommendedFeedRequestSchema = z
  .object({
    title: z.string().min(1).max(240).optional(),
    excerpt: z.string().min(1).max(600).optional(),
    media_kind: RecommendedMediaKindSchema.optional(),
    detected_source_lang: FeedLanguageTagSchema.optional(),
    sort_order: z.number().int().min(0).max(10_000).optional(),
    status: RecommendedFeedStatusSchema.optional(),
    publish_at_ms: z.number().int().min(0).nullable().optional(),
    expire_at_ms: z.number().int().min(0).nullable().optional(),
    updated_by: z.string().min(1).max(128).optional(),
  })
  .strict();

export const WarmupRecommendedFeedRequestSchema = z
  .object({
    target_lang: FeedLanguageTagSchema.optional(),
    max_chars: z.number().int().min(MIN_WARMUP_MAX_CHARS).max(MAX_WARMUP_MAX_CHARS).optional(),
    updated_by: z.string().min(1).max(128).optional(),
  })
  .strict();

export const TakedownRecommendedFeedRequestSchema = z
  .object({
    reason: z.string().min(2).max(500),
    updated_by: z.string().min(1).max(128).optional(),
  })
  .strict();

export const SummarizeRecommendedFeedRequestSchema = z
  .object({
    summary_lang: TargetLanguageSchema.optional(),
    updated_by: z.string().min(1).max(128).optional(),
  })
  .strict();

interface RecommendedPostEntry {
  readonly card: RecommendedFeedItem;
  readonly canonical: CanonicalRecommendedPost;
}

interface PersistedRecommendedFeedFile {
  readonly version: 1;
  readonly default_warmup_max_chars?: number;
  readonly records: readonly RecommendedFeedRecord[];
}

// Encoded using Unicode escapes to enforce runtime content moderation without embedding prohibited UI terms in source code.
const PROHIBITED_FEED_TERMS: readonly string[] = [
  "\u70b9\u8d5e\u6570",
  "\u6536\u85cf\u6570",
  "\u6d4f\u89c8\u91cf",
  "\u4e00\u697c",
  "\u4e8c\u697c",
  "\u5c42\u4e3b",
  "\u63a8\u8350\u5e7f\u573a",
  "\u53d1\u73b0\u70ed\u699c",
];

function createEmptyWarmupState(): RecommendedAudioWarmupState {
  return {
    status: "NOT_WARMED",
    warmed_at_ms: null,
    target_lang: null,
    slice_count: 0,
    total_duration_ms: 0,
    cache_keys: [],
    preview_slices: [],
  };
}

function makeVerifiedUnit(params: {
  readonly unitId: string;
  readonly unitKind: CanonicalUnit["unit_kind"];
  readonly authorId: string;
  readonly isAnonymous: boolean;
  readonly parentId: string | null;
  readonly cleanText: string;
  readonly publishedOffsetHours: number;
}): CanonicalUnit {
  return {
    unit_id: params.unitId,
    unit_kind: params.unitKind,
    author_id: params.authorId,
    is_anonymous: params.isAnonymous,
    parent_id: params.parentId,
    dom_confidence: 1.0,
    lineage_degraded: false,
    media_only_type: "NONE",
    upvotes: 0,
    published_offset_hours: params.publishedOffsetHours,
    clean_text: params.cleanText,
    text_sha256: computeUnitSha256(params.unitId, params.authorId, params.cleanText),
  };
}

const RECOMMENDED_CATALOG: readonly RecommendedPostEntry[] = [
  {
    card: {
      post_id: "sample_bifl_espresso_01",
      title: "商用半自动咖啡机七年维护实测复盘",
      source_domain: "public.samples.internal",
      source_url: "https://public.samples.internal/posts/sample_bifl_espresso_01",
      excerpt: "一台双锅炉家用机连续使用七年的水垢排查、垫圈更换与温控稳定性记录。",
      media_kind: "NONE",
      is_sample: true,
      is_favorite: false,
      detected_source_lang: "zh-CN",
    },
    canonical: {
      post_id: "sample_bifl_espresso_01",
      source_url: "https://public.samples.internal/posts/sample_bifl_espresso_01",
      source_domain: "public.samples.internal",
      client_cache_domain: "PUBLIC",
      detected_source_lang: "zh-CN",
      video_chapter: {
        has_video: false,
        video_chapter_mode: "NONE",
        detected_audio_lang: null,
      },
      units: [
        makeVerifiedUnit({
          unitId: "u_espresso_op",
          unitKind: "POST_BODY",
          authorId: "author_espresso_op",
          isAnonymous: false,
          parentId: null,
          cleanText:
            "这台双锅炉咖啡机用了整整七年，唯一换过三次的是冲煮头硅胶密封圈，每两年除垢一次直到现在压力依然稳定在九巴。",
          publishedOffsetHours: 0,
        }),
        makeVerifiedUnit({
          unitId: "u_espresso_c1",
          unitKind: "COMMENT",
          authorId: "author_water_tech",
          isAnonymous: false,
          parentId: "u_espresso_op",
          cleanText: "硬水地区一定要装软水滤芯，柠檬酸浓度太高反而容易腐蚀黄铜锅炉焊接处。",
          publishedOffsetHours: 1.5,
        }),
        makeVerifiedUnit({
          unitId: "u_espresso_c2",
          unitKind: "COMMENT",
          authorId: "author_repair_bench",
          isAnonymous: false,
          parentId: "u_espresso_c1",
          cleanText: "补充一点：硅胶圈建议买食品级黑色氟橡胶，耐高温不易发硬。",
          publishedOffsetHours: 3,
        }),
      ],
    },
  },
  {
    card: {
      post_id: "feed_hn_anc_transparency_01",
      title: "Using Transparency Mode Without Missing Station Announcements",
      source_domain: "news.ycombinator.com",
      source_url: "https://news.ycombinator.com/item?id=41000001",
      excerpt:
        "Practical audio ducking and EQ tips for listening to spoken threads during rail commutes.",
      media_kind: "IMAGE",
      is_sample: false,
      is_favorite: false,
      detected_source_lang: "en-US",
    },
    canonical: {
      post_id: "feed_hn_anc_transparency_01",
      source_url: "https://news.ycombinator.com/item?id=41000001",
      source_domain: "news.ycombinator.com",
      client_cache_domain: "PUBLIC",
      detected_source_lang: "en-US",
      video_chapter: {
        has_video: false,
        video_chapter_mode: "NONE",
        detected_audio_lang: null,
      },
      units: [
        makeVerifiedUnit({
          unitId: "u_anc_op",
          unitKind: "POST_BODY",
          authorId: "author_commuter_dev",
          isAnonymous: false,
          parentId: null,
          cleanText:
            "When listening to podcasts on the train, setting spoken loudness near minus sixteen LUFS keeps voices clear while letting station chimes cut through safely.",
          publishedOffsetHours: 0,
        }),
        makeVerifiedUnit({
          unitId: "u_anc_c1",
          unitKind: "COMMENT",
          authorId: "author_dsp_eng",
          isAnonymous: false,
          parentId: "u_anc_op",
          cleanText:
            "Keeping inter-utterance pauses slightly wider around three hundred fifty milliseconds also makes announcements easy to notice without rewinding.",
          publishedOffsetHours: 1,
        }),
      ],
    },
  },
  {
    card: {
      post_id: "feed_reddit_usb_c_power_02",
      title: "Why Some USB-C Cables Drop From 100W to 15W Mid-Charge",
      source_domain: "www.reddit.com",
      source_url: "https://www.reddit.com/r/hardware/comments/usb_c_emarker_notes",
      excerpt:
        "Field measurements on e-marker negotiation retries, connector heating, and cable resistance.",
      media_kind: "NONE",
      is_sample: false,
      is_favorite: false,
      detected_source_lang: "en-US",
    },
    canonical: {
      post_id: "feed_reddit_usb_c_power_02",
      source_url: "https://www.reddit.com/r/hardware/comments/usb_c_emarker_notes",
      source_domain: "www.reddit.com",
      client_cache_domain: "PUBLIC",
      detected_source_lang: "en-US",
      video_chapter: {
        has_video: false,
        video_chapter_mode: "NONE",
        detected_audio_lang: null,
      },
      units: [
        makeVerifiedUnit({
          unitId: "u_usbc_op",
          unitKind: "POST_BODY",
          authorId: "author_power_lab",
          isAnonymous: false,
          parentId: null,
          cleanText:
            "If an e-marker chip overheats inside a tight charger housing, the PD controller renegotiates down to five volts at three amps as a thermal safeguard.",
          publishedOffsetHours: 0,
        }),
        makeVerifiedUnit({
          unitId: "u_usbc_c1",
          unitKind: "COMMENT",
          authorId: "author_pcb_tester",
          isAnonymous: false,
          parentId: "u_usbc_op",
          cleanText:
            "Cleaning lint from the phone receptacle often restores full twenty-volt negotiation immediately.",
          publishedOffsetHours: 2,
        }),
      ],
    },
  },
];

export function listRecommendedFeedItems(): readonly RecommendedFeedItem[] {
  return RECOMMENDED_CATALOG.map((entry) => ({ ...entry.card }));
}

export function getCanonicalRecommendedPost(postId: string): CanonicalRecommendedPost | null {
  const matched = RECOMMENDED_CATALOG.find((entry) => entry.card.post_id === postId);
  return matched ? matched.canonical : null;
}

function getFallbackSampleEntry(): RecommendedPostEntry {
  const sample = RECOMMENDED_CATALOG.find((entry) => entry.card.is_sample);
  if (sample) {
    return sample;
  }
  const first = RECOMMENDED_CATALOG[0];
  if (!first) {
    throw new Error("Default recommended sample catalog cannot be empty");
  }
  return first;
}

function createSeedRecords(nowMs: number): RecommendedFeedRecord[] {
  return RECOMMENDED_CATALOG.map((entry, idx) => ({
    post_id: entry.card.post_id,
    region: "Global-Region",
    status: "PUBLISHED",
    sort_order: entry.card.is_sample ? 0 : (idx + 1) * 10,
    is_sample: entry.card.is_sample,
    publish_at_ms: null,
    expire_at_ms: null,
    takedown_reason: null,
    card: { ...entry.card },
    canonical: {
      ...entry.canonical,
      units: entry.canonical.units.map((u) => ({ ...u })),
    },
    audio_warmup: createEmptyWarmupState(),
    created_at_ms: nowMs,
    updated_at_ms: nowMs,
    updated_by: "system_seed",
  }));
}

function findProhibitedFeedTerm(texts: readonly string[]): string | null {
  for (const text of texts) {
    for (const term of PROHIBITED_FEED_TERMS) {
      if (text.includes(term)) {
        return term;
      }
    }
  }
  return null;
}

function validatePublicSourceUrl(
  rawUrl: string,
  traceId: string,
): Result<{ readonly url: string; readonly domain: string }, BffError> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return {
      ok: false,
      error: {
        status: 400,
        error_code: "INVALID_FEED_SOURCE_URL",
        message: "Source URL must be a valid http:// or https:// URL.",
        trace_id: traceId,
      },
    };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return {
      ok: false,
      error: {
        status: 400,
        error_code: "INVALID_FEED_SOURCE_URL",
        message: "Source URL must use http:// or https:// protocol.",
        trace_id: traceId,
      },
    };
  }
  if (isPrivateOrBlockedHost(parsed.hostname)) {
    return {
      ok: false,
      error: {
        status: 400,
        error_code: "BLOCKED_PRIVATE_HOST",
        message: "Private or loopback hosts cannot be imported into recommended feed.",
        trace_id: traceId,
      },
    };
  }
  return {
    ok: true,
    value: {
      url: parsed.toString(),
      domain: parsed.hostname.toLowerCase(),
    },
  };
}

function inferLanguagesFromUnitsFallback(units: readonly CanonicalUnit[]): {
  readonly primaryLang: string;
  readonly unitLanguages: Readonly<Record<string, string>>;
} {
  const detected = detectUnitsLanguagesFallback(
    units.map((u) => ({
      unit_id: u.unit_id,
      unit_kind: u.unit_kind,
      text: u.clean_text,
    })),
    "en-US",
  );
  return {
    primaryLang: detected.primaryLang,
    unitLanguages: detected.unitLanguages,
  };
}

function buildExcerptFromUnits(units: readonly CanonicalUnit[], explicitExcerpt?: string): string {
  const trimmed = explicitExcerpt?.trim() ?? "";
  if (trimmed.length > 0) {
    return trimmed.slice(0, 600);
  }
  const body = units.find((u) => u.unit_kind === "POST_BODY") ?? units[0];
  const raw = body?.clean_text.trim() ?? "";
  if (raw.length <= 200) {
    return raw;
  }
  return `${raw.slice(0, 197)}...`;
}

function toAdminSummary(record: RecommendedFeedRecord): RecommendedFeedAdminSummary {
  const postBodyCount = record.canonical.units.filter((u) => u.unit_kind === "POST_BODY").length;
  const commentCount = record.canonical.units.filter((u) => u.unit_kind === "COMMENT").length;
  return {
    post_id: record.post_id,
    region: record.region,
    status: record.status,
    sort_order: record.sort_order,
    is_sample: record.is_sample,
    publish_at_ms: record.publish_at_ms,
    expire_at_ms: record.expire_at_ms,
    takedown_reason: record.takedown_reason,
    card: { ...record.card },
    ...(record.unit_languages ? { unit_languages: { ...record.unit_languages } } : {}),
    unit_count: record.canonical.units.length,
    post_body_count: postBodyCount,
    comment_count: commentCount,
    audio_warmup: {
      ...record.audio_warmup,
      cache_keys: [...record.audio_warmup.cache_keys],
      preview_slices: record.audio_warmup.preview_slices.map((s) => ({ ...s })),
    },
    ...(record.summary_meta ? { summary_meta: { ...record.summary_meta } } : {}),
    created_at_ms: record.created_at_ms,
    updated_at_ms: record.updated_at_ms,
    updated_by: record.updated_by,
  };
}

function compareFeedOrder(a: RecommendedFeedRecord, b: RecommendedFeedRecord): number {
  if (a.is_sample !== b.is_sample) {
    return a.is_sample ? -1 : 1;
  }
  if (a.sort_order !== b.sort_order) {
    return a.sort_order - b.sort_order;
  }
  if (a.updated_at_ms !== b.updated_at_ms) {
    return b.updated_at_ms - a.updated_at_ms;
  }
  return a.post_id.localeCompare(b.post_id);
}

function isRecordActiveAt(record: RecommendedFeedRecord, nowEpochMs: number): boolean {
  if (record.status !== "PUBLISHED") {
    return false;
  }
  if (record.publish_at_ms !== null && nowEpochMs < record.publish_at_ms) {
    return false;
  }
  if (record.expire_at_ms !== null && nowEpochMs >= record.expire_at_ms) {
    return false;
  }
  return true;
}

function parseCursorOffset(cursor: string | undefined): number {
  if (!cursor) {
    return 0;
  }
  const parsed = Number.parseInt(cursor, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function validateScheduleWindow(
  publishAtMs: number | null,
  expireAtMs: number | null,
  traceId: string,
): BffError | null {
  if (publishAtMs !== null && expireAtMs !== null && expireAtMs <= publishAtMs) {
    return {
      status: 400,
      error_code: "INVALID_SCHEDULE_WINDOW",
      message: "expire_at_ms must be strictly greater than publish_at_ms.",
      trace_id: traceId,
    };
  }
  return null;
}

function isPersistedRecordShape(val: unknown): val is RecommendedFeedRecord {
  if (typeof val !== "object" || val === null || Array.isArray(val)) {
    return false;
  }
  const rec = val as Record<string, unknown>;
  return (
    typeof rec.post_id === "string" &&
    (rec.region === "Global-Region" || rec.region === "CN-Region") &&
    (rec.status === "DRAFT" || rec.status === "PUBLISHED" || rec.status === "ARCHIVED") &&
    typeof rec.card === "object" &&
    rec.card !== null &&
    typeof rec.canonical === "object" &&
    rec.canonical !== null
  );
}

function validateMetadataUpdate(
  existing: RecommendedFeedRecord,
  patch: z.infer<typeof UpdateRecommendedFeedRequestSchema>,
  traceId: string,
): Result<
  {
    readonly nextTitle: string;
    readonly nextExcerpt: string;
    readonly nextPublishAtMs: number | null;
    readonly nextExpireAtMs: number | null;
  },
  BffError
> {
  if (existing.is_sample && patch.status && patch.status !== "PUBLISHED") {
    return {
      ok: false,
      error: {
        status: 409,
        error_code: "SAMPLE_POST_PROTECTED",
        message: "Built-in sample post must remain PUBLISHED to guarantee feed fallback.",
        trace_id: traceId,
      },
    };
  }
  const nextPublishAtMs =
    patch.publish_at_ms !== undefined ? patch.publish_at_ms : existing.publish_at_ms;
  const nextExpireAtMs =
    patch.expire_at_ms !== undefined ? patch.expire_at_ms : existing.expire_at_ms;
  const scheduleErr = validateScheduleWindow(nextPublishAtMs, nextExpireAtMs, traceId);
  if (scheduleErr) {
    return { ok: false, error: scheduleErr };
  }
  const nextTitle = patch.title?.trim() ?? existing.card.title;
  const nextExcerpt = patch.excerpt?.trim() ?? existing.card.excerpt;
  if (findProhibitedFeedTerm([nextTitle, nextExcerpt])) {
    return {
      ok: false,
      error: {
        status: 400,
        error_code: "FEED_REDLINE_TERM_BLOCKED",
        message: "Updated card metadata contains prohibited platform vanity metric or floor terms.",
        trace_id: traceId,
      },
    };
  }
  return {
    ok: true,
    value: { nextTitle, nextExcerpt, nextPublishAtMs, nextExpireAtMs },
  };
}

function validateImportUnitsContent(params: {
  readonly title: string;
  readonly excerpt: string;
  readonly units: readonly CanonicalUnit[];
  readonly traceId: string;
}): BffError | null {
  const hasBody = params.units.some((u) => u.unit_kind === "POST_BODY");
  if (!hasBody) {
    return {
      status: 400,
      error_code: "MISSING_POST_BODY_UNIT",
      message: "Recommended feed post must include at least one POST_BODY unit.",
      trace_id: params.traceId,
    };
  }
  const texts = [params.title, params.excerpt, ...params.units.map((u) => u.clean_text)];
  const matched = findProhibitedFeedTerm(texts);
  if (matched) {
    return {
      status: 400,
      error_code: "FEED_REDLINE_TERM_BLOCKED",
      message: "Content contains prohibited platform vanity metric or floor terminology.",
      trace_id: params.traceId,
    };
  }
  return null;
}

function clampWarmupMaxChars(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw)) {
    return DEFAULT_WARMUP_MAX_CHARS;
  }
  const rounded = Math.round(raw);
  return Math.min(MAX_WARMUP_MAX_CHARS, Math.max(MIN_WARMUP_MAX_CHARS, rounded));
}

export class PersistentRecommendedFeedStore {
  private readonly filePath: string;
  private readonly records = new Map<string, RecommendedFeedRecord>();
  private defaultWarmupMaxChars = DEFAULT_WARMUP_MAX_CHARS;

  constructor(
    dataDir: string,
    private readonly nowEpochMs: () => number = () => Date.now(),
  ) {
    this.filePath = path.join(dataDir, "recommended_feed.json");
    this.loadFromDisk();
  }

  public getDefaultWarmupMaxChars(): number {
    return this.defaultWarmupMaxChars;
  }

  public setDefaultWarmupMaxChars(nextMaxChars: number): number {
    this.defaultWarmupMaxChars = clampWarmupMaxChars(nextMaxChars);
    this.flushToDisk();
    return this.defaultWarmupMaxChars;
  }

  private loadFromDisk(): void {
    const parsed = readJsonFileOrNullSync(this.filePath);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      Array.isArray((parsed as { records?: unknown }).records)
    ) {
      const fileObj = parsed as PersistedRecommendedFeedFile;
      if (typeof fileObj.default_warmup_max_chars === "number") {
        this.defaultWarmupMaxChars = clampWarmupMaxChars(fileObj.default_warmup_max_chars);
      }
      const rawList = fileObj.records;
      for (const item of rawList) {
        if (isPersistedRecordShape(item)) {
          this.records.set(item.post_id, item);
        }
      }
      if (this.records.size > 0) {
        return;
      }
    }
    const seeded = createSeedRecords(this.nowEpochMs());
    for (const rec of seeded) {
      this.records.set(rec.post_id, rec);
    }
    this.flushToDisk();
  }

  private flushToDisk(): void {
    const payload: PersistedRecommendedFeedFile = {
      version: 1,
      default_warmup_max_chars: this.defaultWarmupMaxChars,
      records: [...this.records.values()].sort(compareFeedOrder),
    };
    writeSecureJsonFileSync(this.filePath, payload);
  }

  public listPublishedFeed(params?: {
    readonly region?: RegionCode;
    readonly lang?: string;
    readonly limit?: number;
    readonly cursor?: string;
    readonly nowEpochMs?: number;
  }): PublishedFeedPage {
    const nowMs = params?.nowEpochMs ?? this.nowEpochMs();
    const targetRegion: RegionCode = params?.region ?? "Global-Region";
    const langFilter = params?.lang?.trim().toLowerCase() ?? "";
    const limit = Math.min(50, Math.max(1, params?.limit ?? 20));
    const offset = parseCursorOffset(params?.cursor);

    const activeRecords = [...this.records.values()]
      .filter((rec) => rec.region === targetRegion && isRecordActiveAt(rec, nowMs))
      .filter(
        (rec) => !langFilter || rec.card.detected_source_lang.toLowerCase().startsWith(langFilter),
      )
      .sort(compareFeedOrder);

    if (activeRecords.length === 0) {
      const fallback = getFallbackSampleEntry();
      const etag = `"feed_${sha256HexSync(`fallback|${fallback.card.post_id}`).slice(0, 16)}"`;
      return {
        items: [{ ...fallback.card }],
        next_cursor: null,
        has_more: false,
        etag,
        fallback_used: true,
      };
    }

    const pageSlice = activeRecords.slice(offset, offset + limit);
    const hasMore = offset + limit < activeRecords.length;
    const nextCursor = hasMore ? String(offset + limit) : null;
    const fingerprint = activeRecords
      .map((r) => `${r.post_id}:${r.sort_order}:${r.updated_at_ms}`)
      .join("|");
    const etag = `"feed_${sha256HexSync(`${targetRegion}|${langFilter}|${offset}|${limit}|${fingerprint}`).slice(0, 16)}"`;

    return {
      items: pageSlice.map((rec) => ({ ...rec.card })),
      next_cursor: nextCursor,
      has_more: hasMore,
      etag,
      fallback_used: false,
    };
  }

  public getPublishedCanonicalPost(
    postId: string,
    params?: { readonly nowEpochMs?: number },
  ): CanonicalRecommendedPost | null {
    const nowMs = params?.nowEpochMs ?? this.nowEpochMs();
    const matched = this.records.get(postId);
    if (matched) {
      return isRecordActiveAt(matched, nowMs) ? matched.canonical : null;
    }
    const fallback = getFallbackSampleEntry();
    return fallback.card.post_id === postId ? fallback.canonical : null;
  }

  public listAdminPosts(params?: {
    readonly region?: RegionCode;
    readonly status?: RecommendedFeedStatus;
  }): readonly RecommendedFeedAdminSummary[] {
    return [...this.records.values()]
      .filter((rec) => (!params?.region ? true : rec.region === params.region))
      .filter((rec) => (!params?.status ? true : rec.status === params.status))
      .sort(compareFeedOrder)
      .map(toAdminSummary);
  }

  public getAdminPost(postId: string): RecommendedFeedRecord | null {
    return this.records.get(postId) ?? null;
  }

  public importDraftFromStructured(params: {
    readonly postId?: string;
    readonly region: RegionCode;
    readonly title: string;
    readonly sourceUrl?: string;
    readonly excerpt?: string;
    readonly mediaKind: RecommendedMediaKind;
    readonly detectedSourceLang?: string;
    readonly unitLanguages?: Readonly<Record<string, string>>;
    readonly sortOrder: number;
    readonly publishAtMs: number | null;
    readonly expireAtMs: number | null;
    readonly updatedBy: string;
    readonly units: readonly z.infer<typeof StructuredImportUnitSchema>[];
    readonly traceId: string;
  }): Result<RecommendedFeedRecord, BffError> {
    const scheduleErr = validateScheduleWindow(
      params.publishAtMs,
      params.expireAtMs,
      params.traceId,
    );
    if (scheduleErr) {
      return { ok: false, error: scheduleErr };
    }

    const postId = params.postId?.trim() || `feed_${crypto.randomBytes(6).toString("hex")}`;
    if (this.records.has(postId)) {
      return {
        ok: false,
        error: {
          status: 409,
          error_code: "FEED_POST_ALREADY_EXISTS",
          message: `Feed post '${postId}' already exists.`,
          trace_id: params.traceId,
        },
      };
    }

    const rawSourceUrl = params.sourceUrl?.trim();
    const resolvedSource = rawSourceUrl
      ? validatePublicSourceUrl(rawSourceUrl, params.traceId)
      : {
          ok: true as const,
          value: {
            url: `https://curated.postcommentsreader.app/posts/${postId}`,
            domain: "curated.postcommentsreader.app",
          },
        };
    if (!resolvedSource.ok) {
      return resolvedSource;
    }

    const verifiedUnits = params.units.map((u, idx) =>
      makeVerifiedUnit({
        unitId: u.unit_id?.trim() || `u_${postId}_${idx + 1}`,
        unitKind: u.unit_kind,
        authorId: u.author_id.trim(),
        isAnonymous: Boolean(u.is_anonymous),
        parentId: u.parent_id ?? null,
        cleanText: u.clean_text.trim(),
        publishedOffsetHours: u.published_offset_hours ?? idx * 0.5,
      }),
    );

    const title = params.title.trim().slice(0, 240);
    const excerpt = buildExcerptFromUnits(verifiedUnits, params.excerpt);
    const contentErr = validateImportUnitsContent({
      title,
      excerpt,
      units: verifiedUnits,
      traceId: params.traceId,
    });
    if (contentErr) {
      return { ok: false, error: contentErr };
    }

    const inferred = inferLanguagesFromUnitsFallback(verifiedUnits);
    const detectedLang = params.detectedSourceLang?.trim() || inferred.primaryLang;
    const mergedUnitLanguages: Record<string, string> = {};
    for (let idx = 0; idx < verifiedUnits.length; idx += 1) {
      const unit = verifiedUnits[idx];
      if (!unit) continue;
      const explicitByUnitId = params.unitLanguages?.[unit.unit_id];
      const explicitByIndex = params.unitLanguages?.[`idx_${idx}`];
      mergedUnitLanguages[unit.unit_id] =
        explicitByUnitId ?? explicitByIndex ?? inferred.unitLanguages[unit.unit_id] ?? detectedLang;
    }
    const nowMs = this.nowEpochMs();
    const record: RecommendedFeedRecord = {
      post_id: postId,
      region: params.region,
      status: "DRAFT",
      sort_order: params.sortOrder,
      is_sample: false,
      publish_at_ms: params.publishAtMs,
      expire_at_ms: params.expireAtMs,
      takedown_reason: null,
      card: {
        post_id: postId,
        title,
        source_domain: resolvedSource.value.domain,
        source_url: resolvedSource.value.url,
        excerpt,
        media_kind: params.mediaKind,
        is_sample: false,
        is_favorite: false,
        detected_source_lang: detectedLang,
      },
      canonical: {
        post_id: postId,
        source_url: resolvedSource.value.url,
        source_domain: resolvedSource.value.domain,
        client_cache_domain: "PUBLIC",
        detected_source_lang: detectedLang,
        video_chapter: {
          has_video: params.mediaKind === "VIDEO",
          video_chapter_mode: "NONE",
          detected_audio_lang: null,
        },
        units: verifiedUnits,
      },
      unit_languages: mergedUnitLanguages,
      audio_warmup: createEmptyWarmupState(),
      created_at_ms: nowMs,
      updated_at_ms: nowMs,
      updated_by: params.updatedBy,
    };

    this.records.set(postId, record);
    this.flushToDisk();
    return { ok: true, value: record };
  }

  public importDraftFromParsedPayload(params: {
    readonly parsed: ParsedPostPayload;
    readonly region: RegionCode;
    readonly sourceUrl: string;
    readonly titleOverride?: string;
    readonly excerptOverride?: string;
    readonly mediaKind: RecommendedMediaKind;
    readonly detectedSourceLang?: string;
    readonly unitLanguages?: Readonly<Record<string, string>>;
    readonly sortOrder: number;
    readonly publishAtMs: number | null;
    readonly expireAtMs: number | null;
    readonly updatedBy: string;
    readonly traceId: string;
  }): Result<RecommendedFeedRecord, BffError> {
    return this.importDraftFromStructured({
      region: params.region,
      title: params.titleOverride?.trim() || params.parsed.title || "Untitled Public Thread",
      sourceUrl: params.sourceUrl,
      ...(params.excerptOverride ? { excerpt: params.excerptOverride } : {}),
      mediaKind: params.mediaKind,
      ...(params.detectedSourceLang ? { detectedSourceLang: params.detectedSourceLang } : {}),
      ...(params.unitLanguages ? { unitLanguages: params.unitLanguages } : {}),
      sortOrder: params.sortOrder,
      publishAtMs: params.publishAtMs,
      expireAtMs: params.expireAtMs,
      updatedBy: params.updatedBy,
      units: params.parsed.units.map((u, idx) => {
        const label = u.author_label.trim();
        const isAnon = label.length === 0 || /^anon(ymous)?$/i.test(label) || label === "匿名";
        const authorId = isAnon
          ? `anon_${u.unit_id || idx + 1}`
          : label.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 64) || `author_${idx + 1}`;
        return {
          unit_id: u.unit_id,
          unit_kind: u.unit_kind,
          author_id: authorId,
          is_anonymous: isAnon,
          parent_id: u.parent_id,
          clean_text: u.clean_text,
          published_offset_hours: u.published_offset_hours,
        };
      }),
      traceId: params.traceId,
    });
  }

  public updatePostMetadata(
    postId: string,
    patch: z.infer<typeof UpdateRecommendedFeedRequestSchema>,
    traceId: string,
  ): Result<RecommendedFeedRecord, BffError> {
    const existing = this.records.get(postId);
    if (!existing) {
      return {
        ok: false,
        error: {
          status: 404,
          error_code: "FEED_POST_NOT_FOUND",
          message: `Feed post '${postId}' was not found.`,
          trace_id: traceId,
        },
      };
    }

    const checked = validateMetadataUpdate(existing, patch, traceId);
    if (!checked.ok) {
      return checked;
    }

    const nextLang = patch.detected_source_lang ?? existing.card.detected_source_lang;
    const nextMediaKind = patch.media_kind ?? existing.card.media_kind;
    const nextStatus = patch.status ?? existing.status;

    const updated: RecommendedFeedRecord = {
      ...existing,
      status: nextStatus,
      sort_order: existing.is_sample ? 0 : (patch.sort_order ?? existing.sort_order),
      publish_at_ms: checked.value.nextPublishAtMs,
      expire_at_ms: checked.value.nextExpireAtMs,
      takedown_reason: nextStatus === "PUBLISHED" ? null : existing.takedown_reason,
      card: {
        ...existing.card,
        title: checked.value.nextTitle,
        excerpt: checked.value.nextExcerpt,
        media_kind: nextMediaKind,
        detected_source_lang: nextLang,
      },
      canonical: {
        ...existing.canonical,
        detected_source_lang: nextLang,
      },
      updated_at_ms: this.nowEpochMs(),
      updated_by: patch.updated_by?.trim() || existing.updated_by,
    };

    this.records.set(postId, updated);
    this.flushToDisk();
    return { ok: true, value: updated };
  }

  public updateUnitLanguages(
    postId: string,
    unitLanguages: Readonly<Record<string, string>>,
    primaryLang?: string,
  ): RecommendedFeedRecord | null {
    const existing = this.records.get(postId);
    if (!existing) {
      return null;
    }
    const nextPrimaryLang = primaryLang?.trim() || existing.card.detected_source_lang;
    const updated: RecommendedFeedRecord = {
      ...existing,
      card: {
        ...existing.card,
        detected_source_lang: nextPrimaryLang,
      },
      canonical: {
        ...existing.canonical,
        detected_source_lang: nextPrimaryLang,
      },
      unit_languages: { ...unitLanguages },
    };
    this.records.set(postId, updated);
    this.flushToDisk();
    return updated;
  }

  public recordWarmupResult(
    postId: string,
    warmup: RecommendedAudioWarmupState,
    updatedBy: string,
  ): RecommendedFeedRecord | null {
    const existing = this.records.get(postId);
    if (!existing) {
      return null;
    }
    const updated: RecommendedFeedRecord = {
      ...existing,
      audio_warmup: warmup,
      updated_at_ms: this.nowEpochMs(),
      updated_by: updatedBy,
    };
    this.records.set(postId, updated);
    this.flushToDisk();
    return updated;
  }

  public emergencyTakeDown(
    postId: string,
    params: {
      readonly reason: string;
      readonly updatedBy: string;
      readonly traceId: string;
    },
  ): Result<
    { readonly record: RecommendedFeedRecord; readonly purged_cache_keys: readonly string[] },
    BffError
  > {
    const existing = this.records.get(postId);
    if (!existing) {
      return {
        ok: false,
        error: {
          status: 404,
          error_code: "FEED_POST_NOT_FOUND",
          message: `Feed post '${postId}' was not found.`,
          trace_id: params.traceId,
        },
      };
    }
    if (existing.is_sample) {
      return {
        ok: false,
        error: {
          status: 409,
          error_code: "SAMPLE_POST_PROTECTED",
          message: "Built-in sample post cannot be taken down.",
          trace_id: params.traceId,
        },
      };
    }

    const keysToPurge = [...existing.audio_warmup.cache_keys];
    const updated: RecommendedFeedRecord = {
      ...existing,
      status: "ARCHIVED",
      takedown_reason: params.reason.trim(),
      audio_warmup: createEmptyWarmupState(),
      updated_at_ms: this.nowEpochMs(),
      updated_by: params.updatedBy,
    };
    this.records.set(postId, updated);
    this.flushToDisk();
    return {
      ok: true,
      value: {
        record: updated,
        purged_cache_keys: keysToPurge,
      },
    };
  }

  public applySummaryMetadata(
    postId: string,
    params: {
      readonly title?: string;
      readonly excerpt?: string;
      readonly summaryMeta: RecommendedSummaryMeta;
      readonly updatedBy: string;
      readonly traceId: string;
    },
  ): Result<RecommendedFeedRecord, BffError> {
    const existing = this.records.get(postId);
    if (!existing) {
      return {
        ok: false,
        error: {
          status: 404,
          error_code: "FEED_POST_NOT_FOUND",
          message: `Feed post '${postId}' was not found.`,
          trace_id: params.traceId,
        },
      };
    }
    const nextTitle = params.title?.trim() || existing.card.title;
    const nextExcerpt = params.excerpt?.trim() || existing.card.excerpt;
    if (findProhibitedFeedTerm([nextTitle, nextExcerpt])) {
      return {
        ok: false,
        error: {
          status: 400,
          error_code: "FEED_REDLINE_TERM_BLOCKED",
          message: "Generated summary contains prohibited platform vanity metric or floor terms.",
          trace_id: params.traceId,
        },
      };
    }
    const updated: RecommendedFeedRecord = {
      ...existing,
      card: {
        ...existing.card,
        title: nextTitle.slice(0, 240),
        excerpt: nextExcerpt.slice(0, 600),
      },
      summary_meta: params.summaryMeta,
      updated_at_ms: this.nowEpochMs(),
      updated_by: params.updatedBy,
    };
    this.records.set(postId, updated);
    this.flushToDisk();
    return { ok: true, value: updated };
  }

  public deletePost(
    postId: string,
    traceId: string,
  ): Result<{ readonly post_id: string; readonly purged_cache_keys: readonly string[] }, BffError> {
    const existing = this.records.get(postId);
    if (!existing) {
      return {
        ok: false,
        error: {
          status: 404,
          error_code: "FEED_POST_NOT_FOUND",
          message: `Feed post '${postId}' was not found.`,
          trace_id: traceId,
        },
      };
    }
    if (existing.is_sample) {
      return {
        ok: false,
        error: {
          status: 409,
          error_code: "SAMPLE_POST_PROTECTED",
          message: "Built-in sample post cannot be deleted.",
          trace_id: traceId,
        },
      };
    }
    const keysToPurge = [...existing.audio_warmup.cache_keys];
    this.records.delete(postId);
    this.flushToDisk();
    return { ok: true, value: { post_id: postId, purged_cache_keys: keysToPurge } };
  }
}

function resolveFeedVoiceSlot(
  unit: CanonicalUnit,
  authorSlots: Map<string, string>,
  previousSlot: string | null,
): string {
  if (unit.unit_kind === "POST_BODY") {
    authorSlots.set(unit.author_id, "OP_DEDICATED");
    return "OP_DEDICATED";
  }
  const existing = authorSlots.get(unit.author_id);
  if (existing && existing !== previousSlot) {
    return existing;
  }
  const candidates = ["NETIZEN_SLOT_1", "NETIZEN_SLOT_2", "NETIZEN_SLOT_3"];
  const picked =
    candidates.find((slot) => slot !== previousSlot) ?? candidates[0] ?? "NETIZEN_SLOT_1";
  authorSlots.set(unit.author_id, picked);
  return picked;
}

async function resolveWarmupUnitProvider(params: {
  readonly explicitProvider?: TtsProviderPort;
  readonly cloudVendors?: readonly CloudTtsVendorConfig[];
  readonly region: RegionCode;
  readonly unitLang: string;
  readonly voiceSlot: string;
  readonly usdToCnyRate?: number;
  readonly fetchImpl?: typeof fetch;
  readonly fallbackProvider: TtsProviderPort;
}): Promise<{
  readonly provider: TtsProviderPort;
  readonly providerId: string;
  readonly voiceUsed: string;
}> {
  if (params.explicitProvider) {
    const voiceUsed =
      (await params.explicitProvider.resolveVoiceId?.({
        voiceSlot: params.voiceSlot,
        targetLang: params.unitLang,
      })) ?? params.voiceSlot;
    return {
      provider: params.explicitProvider,
      providerId: params.explicitProvider.providerName,
      voiceUsed,
    };
  }
  const cloudVendors = params.cloudVendors ?? [];
  if (cloudVendors.length === 0) {
    const voiceUsed =
      (await params.fallbackProvider.resolveVoiceId?.({
        voiceSlot: params.voiceSlot,
        targetLang: params.unitLang,
      })) ?? params.voiceSlot;
    return {
      provider: params.fallbackProvider,
      providerId: params.fallbackProvider.providerName,
      voiceUsed,
    };
  }
  const router = new SessionTtsIntelligentRouter(cloudVendors, params.fetchImpl ?? fetch);
  const route = router.resolveRoute({
    deployRegion: params.region,
    tier: "PRO",
    targetLang: params.unitLang,
    ...(params.usdToCnyRate !== undefined ? { usdToCnyRate: params.usdToCnyRate } : {}),
    fallbackProvider: params.fallbackProvider,
  });
  const matchedCloud = cloudVendors.find((v) => v.id === route.explanation.selectedProviderId);
  if (!matchedCloud) {
    const voiceUsed =
      (await params.fallbackProvider.resolveVoiceId?.({
        voiceSlot: params.voiceSlot,
        targetLang: params.unitLang,
      })) ?? params.voiceSlot;
    return {
      provider: params.fallbackProvider,
      providerId: params.fallbackProvider.providerName,
      voiceUsed,
    };
  }
  const voiceUsed = resolveVendorVoiceId(
    matchedCloud.voiceMap,
    params.voiceSlot,
    params.unitLang,
    matchedCloud.protocol,
  );
  return {
    provider: route.primary,
    providerId: route.primary.providerName,
    voiceUsed,
  };
}

function buildWarmupBodySnippet(
  units: readonly CanonicalUnit[],
  maxChars: number,
  tSilMaxMs: number,
): {
  readonly unit: CanonicalUnit;
  readonly snippetText: string;
  readonly charCount: number;
  readonly truncated: boolean;
} | null {
  const bodyUnits = units.filter((u) => u.unit_kind === "POST_BODY");
  const primaryUnit = bodyUnits[0] ?? units[0];
  if (!primaryUnit) {
    return null;
  }
  const combinedBodyRaw =
    bodyUnits.length > 0
      ? bodyUnits
          .map((u) => u.clean_text.trim())
          .filter((t) => t.length > 0)
          .join("\n\n")
      : primaryUnit.clean_text.trim();
  const fullSanitized = sanitizeTtsInputText(combinedBodyRaw, 16_000, tSilMaxMs);
  const codePoints = Array.from(fullSanitized);
  if (codePoints.length <= maxChars) {
    return {
      unit: primaryUnit,
      snippetText: fullSanitized,
      charCount: codePoints.length,
      truncated: false,
    };
  }
  const truncatedText = codePoints.slice(0, maxChars).join("").trim();
  return {
    unit: primaryUnit,
    snippetText: truncatedText,
    charCount: Array.from(truncatedText).length,
    truncated: true,
  };
}

async function synthesizeWarmupUnitSlice(params: {
  readonly record: RecommendedFeedRecord;
  readonly unit: CanonicalUnit;
  readonly snippetText: string;
  readonly charCount: number;
  readonly truncated: boolean;
  readonly index: number;
  readonly voiceSlot: string;
  readonly unitLang: string;
  readonly watermarkProfile: string;
  readonly diskAudioCache: DiskBackedDualDomainAudioCache;
  readonly ttsProvider?: TtsProviderPort;
  readonly cloudVendors?: readonly CloudTtsVendorConfig[];
  readonly usdToCnyRate?: number;
  readonly fetchImpl?: typeof fetch;
  readonly fallbackProvider: TtsProviderPort;
  readonly targetLoudnessLufs: number;
  readonly maxTruePeakDbtp: number;
}): Promise<RecommendedWarmupSlice> {
  const routed = await resolveWarmupUnitProvider({
    ...(params.ttsProvider ? { explicitProvider: params.ttsProvider } : {}),
    ...(params.cloudVendors ? { cloudVendors: params.cloudVendors } : {}),
    region: params.record.region,
    unitLang: params.unitLang,
    voiceSlot: params.voiceSlot,
    ...(params.usdToCnyRate !== undefined ? { usdToCnyRate: params.usdToCnyRate } : {}),
    ...(params.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
    fallbackProvider: params.fallbackProvider,
  });
  const cacheKey = computePublicAudioCacheKey({
    ttsCleanText: params.snippetText,
    targetLang: params.unitLang,
    providerId: routed.providerId,
    providerVoiceId: routed.voiceUsed,
    emotion: "NEUTRAL",
    regionWatermarkProfile: params.watermarkProfile,
  });
  const resolved = await params.diskAudioCache.getOrSynthesizePublicSlice(
    cacheKey,
    async () =>
      routed.provider.synthesizeUtterance({
        ephemeralTaskId: `warmup_${params.record.post_id}`,
        text: params.snippetText,
        targetLang: params.unitLang,
        voiceSlot: params.voiceSlot,
        emotion: "NEUTRAL",
      }),
    {
      voiceUsed: routed.voiceUsed,
      providerUsed: routed.provider.providerName,
    },
  );
  if (!resolved.cacheHit) {
    await params.diskAudioCache.enqueuePublicArchiveSlowTrack({
      cacheKey,
      chunk: resolved.chunk,
      targetLoudnessLufs: params.targetLoudnessLufs,
      maxTruePeakDbtp: params.maxTruePeakDbtp,
    });
  }
  return {
    utterance_id: `warmup_${params.record.post_id}_${params.index + 1}`,
    unit_id: params.unit.unit_id,
    unit_kind: params.unit.unit_kind,
    detected_lang: params.unitLang,
    provider_used: routed.provider.providerName,
    char_count: params.charCount,
    truncated: params.truncated,
    voice_slot: params.voiceSlot,
    cache_key: cacheKey,
    preview_url: `/v2/streams/audio/public/${cacheKey}`,
    duration_ms: resolved.chunk.durationMs,
    cache_hit: resolved.cacheHit,
  };
}

export async function warmupRecommendedPostAudio(params: {
  readonly record: RecommendedFeedRecord;
  readonly targetLang?: string;
  readonly maxChars?: number;
  readonly diskAudioCache: DiskBackedDualDomainAudioCache;
  readonly ttsProvider?: TtsProviderPort;
  readonly cloudVendors?: readonly CloudTtsVendorConfig[];
  readonly usdToCnyRate?: number;
  readonly fetchImpl?: typeof fetch;
  readonly tSilMaxMs: number;
  readonly targetLoudnessLufs: number;
  readonly maxTruePeakDbtp: number;
  readonly nowEpochMs: () => number;
}): Promise<RecommendedAudioWarmupState> {
  const fallbackProvider = new DeterministicWavTtsProvider();
  const effectiveMaxChars = clampWarmupMaxChars(params.maxChars ?? DEFAULT_WARMUP_MAX_CHARS);
  const explicitTargetLang = params.targetLang?.trim() ?? "";
  const defaultTargetLang =
    explicitTargetLang || params.record.card.detected_source_lang || "en-US";
  const watermarkProfile =
    params.record.region === "CN-Region" ? "CN-Region:watermark_v26" : "Global-Region:disclosure";
  const sharedProviderOpts = {
    ...(params.ttsProvider ? { ttsProvider: params.ttsProvider } : {}),
    ...(params.cloudVendors ? { cloudVendors: params.cloudVendors } : {}),
    ...(params.usdToCnyRate !== undefined ? { usdToCnyRate: params.usdToCnyRate } : {}),
    ...(params.fetchImpl ? { fetchImpl: params.fetchImpl } : {}),
  };

  const snippet = buildWarmupBodySnippet(
    params.record.canonical.units,
    effectiveMaxChars,
    params.tSilMaxMs,
  );
  if (!snippet) {
    return {
      status: "WARMED",
      warmed_at_ms: params.nowEpochMs(),
      target_lang: defaultTargetLang,
      max_chars: effectiveMaxChars,
      char_count: 0,
      truncated: false,
      slice_count: 0,
      total_duration_ms: 0,
      cache_keys: [],
      preview_slices: [],
    };
  }

  const authorSlots = new Map<string, string>();
  const voiceSlot = resolveFeedVoiceSlot(snippet.unit, authorSlots, null);
  const unitLang =
    explicitTargetLang || params.record.unit_languages?.[snippet.unit.unit_id] || defaultTargetLang;
  const slice = await synthesizeWarmupUnitSlice({
    record: params.record,
    unit: snippet.unit,
    snippetText: snippet.snippetText,
    charCount: snippet.charCount,
    truncated: snippet.truncated,
    index: 0,
    voiceSlot,
    unitLang,
    watermarkProfile,
    diskAudioCache: params.diskAudioCache,
    ...sharedProviderOpts,
    fallbackProvider,
    targetLoudnessLufs: params.targetLoudnessLufs,
    maxTruePeakDbtp: params.maxTruePeakDbtp,
  });

  return {
    status: "WARMED",
    warmed_at_ms: params.nowEpochMs(),
    target_lang: unitLang,
    max_chars: effectiveMaxChars,
    char_count: snippet.charCount,
    truncated: snippet.truncated,
    slice_count: 1,
    total_duration_ms: slice.duration_ms,
    cache_keys: [slice.cache_key],
    preview_slices: [slice],
  };
}
