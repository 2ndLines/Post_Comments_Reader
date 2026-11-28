import { z } from "zod";

export const RegionCodeSchema = z.enum(["CN-Region", "Global-Region"]);
export type RegionCode = z.infer<typeof RegionCodeSchema>;

export const TierCodeSchema = z.enum(["FREE", "PLUS", "PRO"]);
export type TierCode = z.infer<typeof TierCodeSchema>;

export const CacheDomainSchema = z.enum(["PUBLIC", "PRIVATE"]);
export type CacheDomain = z.infer<typeof CacheDomainSchema>;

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

export const DensityTierSchema = z.enum(["BRIEF", "STANDARD", "DEEP"]);
export type DensityTier = z.infer<typeof DensityTierSchema>;

export const PlaybackStyleSchema = z.enum([
  "SOLO_RADIO",
  "ROUNDTABLE",
  "FIRESIDE",
  "RAPID_FIRE",
  "CROWDSOURCED_LIST",
]);
export type PlaybackStyle = z.infer<typeof PlaybackStyleSchema>;

export const CallerSourceSchema = z.enum([
  "client_stream_plan",
  "client_stream_tts",
  "workbench_clean",
  "workbench_translate",
  "workbench_script_gen",
  "workbench_prompt_evolve",
  "workbench_tts_batch",
  "workbench_tts_audition",
  "admin_feed_summarize",
  "admin_feed_warmup",
  "ops_llm_probe",
]);
export type CallerSource = z.infer<typeof CallerSourceSchema>;

export const ErrorCodeSchema = z.enum([
  "AUTH_UNAUTHENTICATED",
  "AUTH_REVOKED",
  "REGION_MISMATCH",
  "QUOTA_EXHAUSTED",
  "TIER_UPGRADE_REQUIRED",
  "DAILY_FUP_EXCEEDED",
  "REVISION_CONFLICT",
  "PRIVATE_CACHE_FORBIDDEN",
  "SERVER_TTS_UNAVAILABLE_FALLBACK",
  "INTEGRITY_HASH_MISMATCH",
  "INVALID_PAYLOAD",
  "RESOURCE_NOT_FOUND",
  "ADMIN_UNAUTHENTICATED",
  "ADMIN_REAUTH_REQUIRED",
  "ADMIN_SESSION_IDLE_EXPIRED",
  "ADMIN_REGION_MISMATCH",
  "ADMIN_RBAC_FORBIDDEN",
  "MAKER_CHECKER_VIOLATION",
  "COMPENSATION_CAP_EXCEEDED",
  "EXPORT_LIMIT_EXCEEDED",
  "EXACT_CREDENTIAL_REQUIRED",
  "CONFIG_SIGNATURE_INVALID",
  "GATE_ATTESTATION_INVALID",
  "FLAG_DURATION_EXCEEDED",
  "BUDGET_LIMIT_EXCEEDED",
  "STAGING_MUTATION_FORBIDDEN",
  "PRODUCTION_RUNNER_FORBIDDEN",
  "INVALID_EMAIL",
  "INVALID_EMAIL_CODE",
  "EMAIL_CODE_EXPIRED",
  "AUTH_RATE_LIMITED",
  "INVALID_CREDENTIALS",
  "SERVICE_UNAVAILABLE",
  "CLIENT_UPGRADE_REQUIRED",
  "SERVICE_MAINTENANCE",
  "CROSS_LANG_DISABLED",
  "DATA_EXPORT_IN_PROGRESS",
  "COMPLAINT_NOT_SUPPORTED_IN_REGION",
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const EvidenceModeSchema = z.enum(["MOCK", "REPLAY", "LIVE", "DEVICE"]);
export type EvidenceMode = z.infer<typeof EvidenceModeSchema>;

export const CurrencyCodeSchema = z.enum(["CNY", "USD"]);
export type CurrencyCode = z.infer<typeof CurrencyCodeSchema>;

export const TargetLanguageCodeSchema = z.enum([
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
export type TargetLanguageCode = z.infer<typeof TargetLanguageCodeSchema>;

export const PerPostOverrideSchema = z.enum(["AUTO", "TRANSLATED_ONLY", "ORIGINAL_AUDIO"]);
export type PerPostOverride = z.infer<typeof PerPostOverrideSchema>;

export const UnitKindSchema = z.enum(["POST_BODY", "VIDEO_TRANSCRIPT", "COMMENT"]);
export type UnitKind = z.infer<typeof UnitKindSchema>;

export const MediaOnlyTypeSchema = z.enum(["NONE", "IMAGE"]);
export type MediaOnlyType = z.infer<typeof MediaOnlyTypeSchema>;

export const VideoChapterModeSchema = z.enum([
  "NONE",
  "SKIP_BGM",
  "NATIVE_TRACK",
  "LOCAL_ASR_TRANSLATE",
]);
export type VideoChapterMode = z.infer<typeof VideoChapterModeSchema>;

export const UtteranceKindSchema = z.enum([
  "HOST_TRANSITION",
  "SAME_LANG_VERBATIM",
  "CROSS_LANG_TRANSLATED",
  "MEDIA_NOTICE",
]);
export type UtteranceKind = z.infer<typeof UtteranceKindSchema>;

export const EarconCueSchema = z.enum([
  "TUNING_WAIT",
  "TOPIC_SWITCH",
  "BOOKMARK_CONFIRM",
  "FALLBACK_ALERT",
  "MAIN_POST_OPEN",
  "DEPTH_SHIFT",
  "OFFLINE_FALLBACK",
]);
export type EarconCue = z.infer<typeof EarconCueSchema>;

export const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);
export type Sha256Hex = z.infer<typeof Sha256HexSchema>;

export const ApiErrorSchema = z
  .object({
    error_code: ErrorCodeSchema,
    message: z.string().min(1).max(500),
    trace_id: z.string().min(1).max(64),
  })
  .strict();
export type ApiError = z.infer<typeof ApiErrorSchema>;
