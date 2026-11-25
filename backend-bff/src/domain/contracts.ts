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
export type DirectorMode = z.infer<typeof DirectorModeSchema>;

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
export type EmotionTag = z.infer<typeof EmotionTagSchema>;

export const TIER_1_LANGS = [
  "zh-CN",
  "zh-TW",
  "en-US",
  "en-GB",
  "ja-JP",
  "ko-KR",
  "es-ES",
  "fr-FR",
  "de-DE",
] as const;

export const TIER_2_LANGS = [
  "pt-BR",
  "it-IT",
  "ru-RU",
  "id-ID",
  "th-TH",
  "vi-VN",
  "ar-SA",
] as const;

export type LanguageTier = "TIER_1" | "TIER_2" | "TIER_3";

const TIER_1_SET: ReadonlySet<string> = new Set(TIER_1_LANGS);
const TIER_2_SET: ReadonlySet<string> = new Set(TIER_2_LANGS);

export function getLanguageTier(lang: string): LanguageTier {
  if (TIER_1_SET.has(lang)) {
    return "TIER_1";
  }
  if (TIER_2_SET.has(lang)) {
    return "TIER_2";
  }
  return "TIER_3";
}

export const TargetLanguageSchema = z.enum([...TIER_1_LANGS, ...TIER_2_LANGS]);
export type TargetLanguageCode = z.infer<typeof TargetLanguageSchema>;

export const PerPostOverrideSchema = z.enum(["AUTO", "TRANSLATED_ONLY", "ORIGINAL_AUDIO"]);
export type PerPostOverride = z.infer<typeof PerPostOverrideSchema>;

export const UtteranceKindSchema = z.enum([
  "HOST_TRANSITION",
  "SAME_LANG_VERBATIM",
  "CROSS_LANG_TRANSLATED",
  "MEDIA_NOTICE",
]);
export type UtteranceKind = z.infer<typeof UtteranceKindSchema>;

export const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const DirectorPrefsSchema = z
  .object({
    mode: DirectorModeSchema,
    density_tier: DensityTierSchema,
    op_must_read: z.boolean(),
    pitfall_boost: z.boolean(),
    filter_low_info: z.boolean(),
  })
  .strict();
export type DirectorPrefs = z.infer<typeof DirectorPrefsSchema>;

export const LanguagePrefsSchema = z
  .object({
    target_lang: TargetLanguageSchema,
    passthrough_langs: z.array(TargetLanguageSchema).max(16),
    per_post_override: PerPostOverrideSchema,
  })
  .strict();
export type LanguagePrefs = z.infer<typeof LanguagePrefsSchema>;

export const CanonicalUnitSchema = z
  .object({
    unit_id: z.string().min(1).max(128),
    unit_kind: z.enum(["POST_BODY", "VIDEO_TRANSCRIPT", "COMMENT"]),
    author_id: z.string().min(1).max(128),
    is_anonymous: z.boolean(),
    parent_id: z.string().max(128).nullable(),
    dom_confidence: z.number().min(0).max(1).optional(),
    lineage_degraded: z.boolean(),
    media_only_type: z.enum(["NONE", "IMAGE"]),
    upvotes: z.number().int(),
    published_offset_hours: z.number().min(0),
    clean_text: z.string().max(32768),
    text_sha256: Sha256HexSchema,
  })
  .strict();
export type CanonicalUnit = z.infer<typeof CanonicalUnitSchema>;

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
    start_unit_id: z.string().min(1).max(128).optional(),
    units: z.array(CanonicalUnitSchema).min(1).max(200),
  })
  .strict();
export type OrchestrateRequest = z.infer<typeof OrchestrateRequestSchema>;

export const AudioDescriptorSchema = z
  .object({
    stream_url: z.string().url(),
    duration_ms: z.number().int().min(1),
    audio_sha256: Sha256HexSchema,
  })
  .strict();
export type AudioDescriptor = z.infer<typeof AudioDescriptorSchema>;

export const SessionMetaEventSchema = z
  .object({
    event: z.literal("session_meta"),
    ephemeral_task_id: z.string().min(8).max(64),
    detected_source_lang: z.string().min(2).max(16),
    effective_target_lang: TargetLanguageSchema,
    need_translation: z.boolean(),
    effective_cache_domain: CacheDomainSchema,
    compliance_flags: z
      .object({
        ai_generated_disclosure: z.boolean(),
        deep_synthesis_watermark: z.boolean(),
      })
      .strict(),
    override_rejected_reason: z.enum(["SOURCE_LANG_TIER3_UNSUPPORTED_FOR_AUDIO"]).nullable(),
  })
  .strict();
export type SessionMetaEvent = z.infer<typeof SessionMetaEventSchema>;

export const VideoChapterDirectiveEventSchema = z
  .object({
    event: z.literal("video_chapter_directive"),
    chapter_id: z.string(),
    directive: z.enum(["NONE", "SKIP_BGM", "PLAY_NATIVE_TRACK", "LOCAL_ASR_TRANSLATE"]),
    fallback_notice: z.string().nullable(),
  })
  .strict();
export type VideoChapterDirectiveEvent = z.infer<typeof VideoChapterDirectiveEventSchema>;

export const ChapterOpenEventSchema = z
  .object({
    event: z.literal("chapter_open"),
    chapter_id: z.string(),
    chapter_index: z.number().int().min(0),
    title: z.string().min(1).max(120),
    earcon_cue: z.enum(["TOPIC_SWITCH", "MAIN_POST_OPEN", "DEPTH_SHIFT", "OFFLINE_FALLBACK"]),
  })
  .strict();
export type ChapterOpenEvent = z.infer<typeof ChapterOpenEventSchema>;

export const SameLangVerbatimUtteranceSchema = z
  .object({
    event: z.literal("utterance_ready"),
    utterance_seq: z.number().int().min(1),
    utterance_id: z.string(),
    chapter_id: z.string(),
    utterance_kind: z.literal("SAME_LANG_VERBATIM"),
    unit_id: z.string(),
    text_sha256: Sha256HexSchema,
    voice_slot: z.string(),
    emotion: EmotionTagSchema,
    pause_before_ms: z.number().int().min(0),
    audio_descriptor: AudioDescriptorSchema,
  })
  .strict();
export type SameLangVerbatimUtterance = z.infer<typeof SameLangVerbatimUtteranceSchema>;

export const CrossLangTranslatedUtteranceSchema = z
  .object({
    event: z.literal("utterance_ready"),
    utterance_seq: z.number().int().min(1),
    utterance_id: z.string(),
    chapter_id: z.string(),
    utterance_kind: z.literal("CROSS_LANG_TRANSLATED"),
    unit_id: z.string(),
    source_text_sha256: Sha256HexSchema,
    translated_tts_text: z.string().min(1),
    voice_slot: z.string(),
    emotion: EmotionTagSchema,
    pause_before_ms: z.number().int().min(0),
    audio_descriptor: AudioDescriptorSchema,
  })
  .strict();
export type CrossLangTranslatedUtterance = z.infer<typeof CrossLangTranslatedUtteranceSchema>;

export const HostTransitionUtteranceSchema = z
  .object({
    event: z.literal("utterance_ready"),
    utterance_seq: z.number().int().min(1),
    utterance_id: z.string(),
    chapter_id: z.string(),
    utterance_kind: z.literal("HOST_TRANSITION"),
    voice_slot: z.string(),
    emotion: EmotionTagSchema,
    pause_before_ms: z.number().int().min(0),
    host_text: z.string().min(1).max(300),
    audio_descriptor: AudioDescriptorSchema,
  })
  .strict();
export type HostTransitionUtterance = z.infer<typeof HostTransitionUtteranceSchema>;

export const MediaNoticeUtteranceSchema = z
  .object({
    event: z.literal("utterance_ready"),
    utterance_seq: z.number().int().min(1),
    utterance_id: z.string(),
    chapter_id: z.string(),
    utterance_kind: z.literal("MEDIA_NOTICE"),
    unit_id: z.string(),
    voice_slot: z.string(),
    emotion: EmotionTagSchema,
    pause_before_ms: z.number().int().min(0),
    notice_text: z.string(),
    audio_descriptor: AudioDescriptorSchema,
  })
  .strict();
export type MediaNoticeUtterance = z.infer<typeof MediaNoticeUtteranceSchema>;

export const MeteringCheckpointEventSchema = z
  .object({
    event: z.literal("metering_checkpoint"),
    billed_standard_duration_ms: z.number().int().min(0),
    remaining_quota_ms: z.number().int().min(0),
  })
  .strict();
export type MeteringCheckpointEvent = z.infer<typeof MeteringCheckpointEventSchema>;

export const HandoverUnitSchema = z
  .object({
    unit_id: z.string(),
    utterance_kind: z.enum(["SAME_LANG_VERBATIM", "CROSS_LANG_TRANSLATED"]),
    text_sha256: Sha256HexSchema,
    translated_tts_text: z.string().nullable(),
  })
  .strict()
  .superRefine((val, ctx) => {
    if (val.utterance_kind === "SAME_LANG_VERBATIM" && val.translated_tts_text !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "SAME_LANG_VERBATIM handover unit must have translated_tts_text=null",
      });
    }
  });
export type HandoverUnit = z.infer<typeof HandoverUnitSchema>;

export const QuotaExhaustedHandoverEventSchema = z
  .object({
    event: z.literal("quota_exhausted_handover"),
    completed_utterance_seq: z.number().int().min(0),
    remaining_quota_ms: z.literal(0),
    handover_units: z.array(HandoverUnitSchema),
  })
  .strict();
export type QuotaExhaustedHandoverEvent = z.infer<typeof QuotaExhaustedHandoverEventSchema>;

export const StreamEventUnionSchema = z.union([
  SessionMetaEventSchema,
  VideoChapterDirectiveEventSchema,
  ChapterOpenEventSchema,
  SameLangVerbatimUtteranceSchema,
  CrossLangTranslatedUtteranceSchema,
  HostTransitionUtteranceSchema,
  MediaNoticeUtteranceSchema,
  MeteringCheckpointEventSchema,
  QuotaExhaustedHandoverEventSchema,
]);
export type StreamEventUnion = z.infer<typeof StreamEventUnionSchema>;

export type Result<T, E> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: E };

export type BffHttpStatus = 400 | 401 | 402 | 403 | 404 | 409 | 410 | 422 | 429 | 500 | 502 | 503;

export interface BffError {
  readonly status: BffHttpStatus;
  readonly error_code: string;
  readonly message: string;
  readonly trace_id: string;
}

export function validateOutboundSseEvent(event: unknown): Result<StreamEventUnion, string> {
  const parsed = StreamEventUnionSchema.safeParse(event);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues.map((i) => i.message).join("; ") };
  }
  return { ok: true, value: parsed.data };
}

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
