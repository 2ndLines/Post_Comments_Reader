import { z } from "zod";
import {
  CacheDomainSchema,
  DensityTierSchema,
  EarconCueSchema,
  EmotionTagSchema,
  ErrorCodeSchema,
  MediaOnlyTypeSchema,
  PerPostOverrideSchema,
  PlaybackStyleSchema,
  RegionCodeSchema,
  Sha256HexSchema,
  TargetLanguageCodeSchema,
  UnitKindSchema,
  UtteranceKindSchema,
  VideoChapterModeSchema,
} from "./common.ts";

// Nullable fields of the orchestrate request accept a missing key as `null` (`.default(null)`):
// the iOS generated client omits nil values (ADR 0011); the parsed value is still `string | null`.
export const VideoChapterDescriptorSchema = z
  .object({
    has_video: z.boolean(),
    video_chapter_mode: VideoChapterModeSchema,
    detected_audio_lang: z.string().min(2).max(16).nullable().default(null),
  })
  .strict();
export type VideoChapterDescriptor = z.infer<typeof VideoChapterDescriptorSchema>;

export const CanonicalUnitSchema = z
  .object({
    unit_id: z.string().min(1).max(128),
    unit_kind: UnitKindSchema,
    author_id: z.string().min(1).max(128),
    is_anonymous: z.boolean(),
    parent_id: z.string().min(1).max(128).nullable().default(null),
    dom_confidence: z.number().min(0).max(1).optional(),
    lineage_degraded: z.boolean(),
    media_only_type: MediaOnlyTypeSchema,
    upvotes: z.number().int(),
    published_offset_hours: z.number().min(0),
    clean_text: z.string().max(32768),
    text_sha256: Sha256HexSchema,
  })
  .strict();
export type CanonicalUnit = z.infer<typeof CanonicalUnitSchema>;

export const LanguagePrefsSchema = z
  .object({
    target_lang: TargetLanguageCodeSchema,
    passthrough_langs: z.array(TargetLanguageCodeSchema).max(16),
    per_post_override: PerPostOverrideSchema,
  })
  .strict();
export type LanguagePrefs = z.infer<typeof LanguagePrefsSchema>;

export const DirectorPrefsSchema = z
  .object({
    playback_style: PlaybackStyleSchema,
    density_tier: DensityTierSchema,
    op_must_read: z.boolean(),
    pitfall_boost: z.boolean(),
    filter_low_info: z.boolean(),
  })
  .strict();
export type DirectorPrefs = z.infer<typeof DirectorPrefsSchema>;

export const ResumeCursorSchema = z
  .object({
    ephemeral_task_id: z.string().min(8).max(64).nullable().default(null),
    last_ack_utterance_seq: z.number().int().min(0),
    controller_epoch: z.number().int().min(1),
    demand_revision: z.number().int().min(1),
  })
  .strict();
export type ResumeCursor = z.infer<typeof ResumeCursorSchema>;

export const OrchestrateStreamRequestSchema = z
  .object({
    post_id: z.string().min(1).max(128),
    source_domain: z.string().min(1).max(255),
    client_cache_domain: CacheDomainSchema,
    language_prefs: LanguagePrefsSchema,
    director_prefs: DirectorPrefsSchema,
    video_chapter: VideoChapterDescriptorSchema,
    controller_epoch: z.number().int().min(1),
    demand_revision: z.number().int().min(1),
    resume_cursor: ResumeCursorSchema.optional(),
    start_unit_id: z.string().min(1).max(128).optional(),
    units: z.array(CanonicalUnitSchema).min(1).max(200),
  })
  .strict();
export type OrchestrateStreamRequest = z.infer<typeof OrchestrateStreamRequestSchema>;

export const AudioDescriptorSchema = z
  .object({
    stream_url: z.string().url().max(2048),
    audio_duration_ms: z.number().int().min(1),
    audio_bytes: z.number().int().min(1),
    audio_sha256: Sha256HexSchema,
    audio_codec_profile: z.string().min(1).max(64),
  })
  .strict();
export type AudioDescriptor = z.infer<typeof AudioDescriptorSchema>;

export const OverrideRejectedReasonSchema = z.enum(["SOURCE_LANG_TIER3_UNSUPPORTED_FOR_AUDIO"]);
export type OverrideRejectedReason = z.infer<typeof OverrideRejectedReasonSchema>;

export const SessionMetaEventSchema = z
  .object({
    event: z.literal("session_meta"),
    ephemeral_task_id: z.string().min(8).max(64),
    controller_epoch: z.number().int().min(1),
    demand_revision: z.number().int().min(1),
    detected_source_lang: z.string().min(2).max(16),
    effective_target_lang: TargetLanguageCodeSchema,
    need_translation: z.boolean(),
    effective_cache_domain: CacheDomainSchema,
    ai_generated_disclosure: z.boolean(),
    deep_synthesis_watermark: z.boolean(),
    override_rejected_reason: OverrideRejectedReasonSchema.nullable(),
  })
  .strict();
export type SessionMetaEvent = z.infer<typeof SessionMetaEventSchema>;

export const ChapterOpenEventSchema = z
  .object({
    event: z.literal("chapter_open"),
    chapter_id: z.string().min(1).max(64),
    chapter_index: z.number().int().min(0),
    title: z.string().min(1).max(120),
    earcon_cue: EarconCueSchema,
  })
  .strict();
export type ChapterOpenEvent = z.infer<typeof ChapterOpenEventSchema>;

export const UtteranceReadyEventSchema = z
  .object({
    event: z.literal("utterance_ready"),
    utterance_seq: z.number().int().min(1),
    utterance_id: z.string().min(1).max(64),
    chapter_id: z.string().min(1).max(64),
    utterance_kind: UtteranceKindSchema,
    unit_id: z.string().min(1).max(128).nullable(),
    text_sha256: Sha256HexSchema.nullable(),
    server_text_sha256: Sha256HexSchema,
    audio_sha256: Sha256HexSchema,
    translated_tts_text: z.string().min(1).nullable(),
    host_text: z.string().min(1).max(300).nullable(),
    voice_slot: z.string().min(1).max(64),
    emotion: EmotionTagSchema,
    pause_before_ms: z.number().int().min(0),
    audio_descriptor: AudioDescriptorSchema,
  })
  .strict();
export type UtteranceReadyEvent = z.infer<typeof UtteranceReadyEventSchema>;

export const WindowPausedEventSchema = z
  .object({
    event: z.literal("window_paused"),
    resume_cursor: ResumeCursorSchema,
    controller_epoch: z.number().int().min(1),
    demand_revision: z.number().int().min(1),
    buffered_audio_sec: z.number().int().min(0),
    emitted_utterance_count: z.number().int().min(0),
    remaining_utterance_count: z.number().int().min(0),
  })
  .strict();
export type WindowPausedEvent = z.infer<typeof WindowPausedEventSchema>;

export const MeteringStageSchema = z.enum(["text", "tts", "cache_hit", "replay_free"]);
export type MeteringStage = z.infer<typeof MeteringStageSchema>;

export const MeteringCheckpointEventSchema = z
  .object({
    event: z.literal("metering_checkpoint"),
    remaining_mc: z.number().int().min(0),
    delta_mc: z.number().int().min(0),
    billed_duration_ms: z.number().int().min(0),
    stage: MeteringStageSchema,
  })
  .strict();
export type MeteringCheckpointEvent = z.infer<typeof MeteringCheckpointEventSchema>;

export const HandoverUnitSchema = z
  .object({
    unit_id: z.string().min(1).max(128),
    utterance_kind: z.enum(["SAME_LANG_VERBATIM", "CROSS_LANG_TRANSLATED"]),
    text_sha256: Sha256HexSchema,
    translated_tts_text: z.string().min(1).nullable(),
  })
  .strict();
export type HandoverUnit = z.infer<typeof HandoverUnitSchema>;

export const QuotaExhaustedHandoverEventSchema = z
  .object({
    event: z.literal("quota_exhausted_handover"),
    completed_utterance_seq: z.number().int().min(0),
    remaining_mc: z.literal(0),
    controller_epoch: z.number().int().min(1),
    demand_revision: z.number().int().min(1),
    handover_units: z.array(HandoverUnitSchema),
  })
  .strict();
export type QuotaExhaustedHandoverEvent = z.infer<typeof QuotaExhaustedHandoverEventSchema>;

export const SessionOpenedEventSchema = z
  .object({
    event: z.literal("session_opened"),
    ephemeral_task_id: z.string().min(8).max(64),
    controller_epoch: z.number().int().min(1),
    demand_revision: z.number().int().min(1),
    support_code: z.string().min(1).max(64),
    region_code: RegionCodeSchema,
    detected_source_lang: z.string().min(2).max(16),
    effective_target_lang: TargetLanguageCodeSchema,
    need_translation: z.boolean(),
    effective_cache_domain: CacheDomainSchema,
  })
  .strict();
export type SessionOpenedEvent = z.infer<typeof SessionOpenedEventSchema>;

export const StreamCompleteEventSchema = z
  .object({
    event: z.literal("stream_complete"),
    ephemeral_task_id: z.string().min(8).max(64),
    controller_epoch: z.number().int().min(1),
    demand_revision: z.number().int().min(1),
    resume_cursor: ResumeCursorSchema,
    support_code: z.string().min(1).max(64),
    emitted_utterance_count: z.number().int().min(0),
  })
  .strict();
export type StreamCompleteEvent = z.infer<typeof StreamCompleteEventSchema>;

export const StreamErrorEventSchema = z
  .object({
    event: z.literal("stream_error"),
    error_code: ErrorCodeSchema,
    message: z.string().min(1).max(500),
    support_code: z.string().min(1).max(64),
    controller_epoch: z.number().int().min(1),
    demand_revision: z.number().int().min(1),
  })
  .strict();
export type StreamErrorEvent = z.infer<typeof StreamErrorEventSchema>;

export const StreamEventUnionSchema = z.discriminatedUnion("event", [
  SessionOpenedEventSchema,
  SessionMetaEventSchema,
  ChapterOpenEventSchema,
  UtteranceReadyEventSchema,
  WindowPausedEventSchema,
  MeteringCheckpointEventSchema,
  QuotaExhaustedHandoverEventSchema,
  StreamCompleteEventSchema,
  StreamErrorEventSchema,
]);

function validateUtteranceInvariants(event: UtteranceReadyEvent, ctx: z.RefinementCtx): void {
  if (event.utterance_kind === "SAME_LANG_VERBATIM") {
    if (event.translated_tts_text !== null || event.host_text !== null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "SAME_LANG_VERBATIM MUST NOT carry translated_tts_text or host_text",
      });
    }
    if (event.unit_id === null || event.text_sha256 === null) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "SAME_LANG_VERBATIM MUST specify unit_id and text_sha256",
      });
    }
  }
  if (event.audio_sha256 !== event.audio_descriptor.audio_sha256) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "audio_sha256 must match audio_descriptor.audio_sha256",
    });
  }
}

export const StreamEventSchema = StreamEventUnionSchema.superRefine((val, ctx) => {
  if (val.event === "utterance_ready") {
    validateUtteranceInvariants(val, ctx);
  }
});
export type StreamEvent = z.infer<typeof StreamEventSchema>;

export const OnboardingSampleItemSchema = z
  .object({
    post_id: z.string().min(1).max(128),
    title: z.string().min(1).max(200),
    manifest_url: z.string().url().max(2048),
    estimated_duration_sec: z.number().int().min(1),
  })
  .strict();
export type OnboardingSampleItem = z.infer<typeof OnboardingSampleItemSchema>;

export const OnboardingSamplesResponseSchema = z
  .object({
    samples: z.array(OnboardingSampleItemSchema),
  })
  .strict();
export type OnboardingSamplesResponse = z.infer<typeof OnboardingSamplesResponseSchema>;
