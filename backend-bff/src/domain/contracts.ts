import { z } from "zod";

export const RegionCodeSchema = z.enum(["CN-Region", "Global-Region"]);
export type RegionCode = z.infer<typeof RegionCodeSchema>;

export const CacheDomainSchema = z.enum(["PUBLIC", "PRIVATE"]);
export type CacheDomain = z.infer<typeof CacheDomainSchema>;

export const SubscriptionTierSchema = z.enum(["FREE", "PLUS", "PRO"]);
export type SubscriptionTier = z.infer<typeof SubscriptionTierSchema>;

export const DensityTierSchema = z.enum(["BRIEF", "STANDARD", "DEEP"]);
export type DensityTier = z.infer<typeof DensityTierSchema>;

export const DirectorModeSchema = z.enum([
  "SOLO_RADIO",
  "ROUNDTABLE",
  "FIRESIDE",
  "RAPID_FIRE",
  "CROWDSOURCED_LIST",
]);

export const EmotionTagSchema = z.enum([
  "NEUTRAL",
  "EMPHATIC",
  "SARCASTIC",
  "LAUGHING",
  "DOUBTFUL",
  "SOLEMN",
  "EXCITED",
  "WHISPER",
]);

export const TargetLanguageSchema = z.enum([
  "zh-CN",
  "zh-TW",
  "en-US",
  "en-GB",
  "ja-JP",
  "ko-KR",
  "es-ES",
  "fr-FR",
  "de-DE",
  "pt-BR",
  "it-IT",
  "ru-RU",
  "id-ID",
  "th-TH",
  "vi-VN",
  "ar-SA",
]);

export const DirectorPrefsSchema = z
  .object({
    mode: DirectorModeSchema,
    density_tier: DensityTierSchema,
    op_must_read: z.boolean(),
    pitfall_boost: z.boolean(),
    filter_low_info: z.boolean(),
  })
  .strict();

export const LanguagePrefsSchema = z
  .object({
    target_lang: TargetLanguageSchema,
    passthrough_langs: z.array(TargetLanguageSchema).max(16),
    per_post_override: z.enum(["AUTO", "TRANSLATED_ONLY", "ORIGINAL_AUDIO"]),
  })
  .strict();

export const CanonicalUnitSchema = z
  .object({
    unit_id: z.string().min(1).max(128),
    unit_kind: z.enum(["POST_BODY", "VIDEO_TRANSCRIPT", "COMMENT"]),
    author_id: z.string().min(1).max(128),
    is_anonymous: z.boolean(),
    parent_id: z.string().max(128).nullable(),
    lineage_degraded: z.boolean(),
    media_only_type: z.enum(["NONE", "IMAGE"]),
    upvotes: z.number().int(),
    published_offset_hours: z.number().min(0),
    clean_text: z.string().max(32768),
    text_sha256: z.string().regex(/^[0-9a-f]{64}$/),
  })
  .strict();

export const OrchestrateRequestSchema = z
  .object({
    post_id: z.string().min(1).max(128),
    source_domain: z.string().min(1).max(255),
    client_cache_domain: CacheDomainSchema,
    language_prefs: LanguagePrefsSchema,
    director_prefs: DirectorPrefsSchema,
    video_chapter: z
      .object({
        has_video: z.boolean(),
        video_chapter_mode: z.enum(["NONE", "SKIP_BGM", "NATIVE_TRACK", "LOCAL_ASR_TRANSLATE"]),
        detected_audio_lang: z.string().max(16).nullable(),
      })
      .strict(),
    resume_cursor: z
      .object({
        ephemeral_task_id: z.string().max(64).nullable(),
        last_ack_utterance_seq: z.number().int().min(0),
      })
      .strict()
      .optional(),
    units: z.array(CanonicalUnitSchema).min(1).max(200),
  })
  .strict();

export type OrchestrateRequest = z.infer<typeof OrchestrateRequestSchema>;

export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export function resolveEffectiveCacheDomain(
  clientReported: CacheDomain,
  sourceDomain: string,
  publicWhitelistDomains: ReadonlySet<string>,
): CacheDomain {
  if (clientReported === "PRIVATE" || !publicWhitelistDomains.has(sourceDomain.toLowerCase())) {
    return "PRIVATE";
  }
  return "PUBLIC";
}

export function checkDensityTierEntitlement(
  subscriptionTier: SubscriptionTier,
  requestedDensity: DensityTier,
): Result<true, "TIER_UPGRADE_REQUIRED"> {
  if (requestedDensity === "DEEP" && subscriptionTier !== "PRO") {
    return { ok: false, error: "TIER_UPGRADE_REQUIRED" };
  }
  return { ok: true, value: true };
}
