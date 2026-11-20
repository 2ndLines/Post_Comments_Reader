import { z } from "zod";
import {
  EmotionTagSchema,
  type OrchestrateRequest,
  type RegionCode,
  RegionCodeSchema,
  TargetLanguageSchema,
  UtteranceKindSchema,
} from "../../domain/contracts";
import type { AnonymousOrchestratorPort, OrchestratorSessionPlan } from "../../ports";

const BridgeVerifiedDraftEventSchema = z
  .object({
    event: z.literal("verified_draft"),
    ephemeral_task_id: z.string(),
    utterance_seq: z.number().int().min(1),
    chapter_id: z.string(),
    chapter_title: z.string(),
    utterance_kind: UtteranceKindSchema,
    unit_id: z.string(),
    author_id: z.string(),
    is_anonymous: z.boolean(),
    is_op: z.boolean(),
    parent_author_entity_id: z.string().nullable(),
    emotion: EmotionTagSchema,
    pause_before_ms: z.number().int().min(0),
    text_sha256: z.string(),
    synthesized_text: z.string(),
  })
  .strict();

const BridgeSessionMetaSchema = z
  .object({
    event: z.literal("session_meta"),
    ephemeral_task_id: z.string(),
    region_code: RegionCodeSchema,
    detected_source_lang: z.string(),
    effective_target_lang: TargetLanguageSchema,
    need_translation: z.boolean(),
    override_rejected_reason: z.enum(["SOURCE_LANG_TIER3_UNSUPPORTED_FOR_AUDIO"]).nullable(),
    suppress_emotions_to_neutral: z.boolean(),
  })
  .strict();

const BridgeStreamPlanResponseSchema = z
  .object({
    ephemeral_task_id: z.string(),
    status: z.enum(["COMPLETED", "ABORTED"]),
    abort_reason: z.string().nullable(),
    session_meta: BridgeSessionMetaSchema,
    events: z.array(BridgeVerifiedDraftEventSchema),
    guard_metrics: z.record(z.unknown()),
  })
  .strict();

export interface HttpOrchestratorBridgeOptions {
  readonly baseUrl: string;
  readonly fetchImpl?: typeof fetch;
}

export class HttpBridgeOrchestratorAdapter implements AnonymousOrchestratorPort {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: HttpOrchestratorBridgeOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  public async planAndVerify(params: {
    readonly ephemeralTaskId: string;
    readonly regionCode: RegionCode;
    readonly request: OrchestrateRequest;
  }): Promise<OrchestratorSessionPlan> {
    // ZDR contract: strictly match AnonymousOrchestrateRequest in contracts/internal_orchestrator.proto
    const anonymousPayload = {
      ephemeral_task_id: params.ephemeralTaskId,
      region_code: params.regionCode,
      post_id: params.request.post_id,
      target_lang: params.request.language_prefs.target_lang,
      passthrough_langs: params.request.language_prefs.passthrough_langs,
      per_post_override: params.request.language_prefs.per_post_override,
      director_mode: params.request.director_prefs.mode,
      density_tier: params.request.director_prefs.density_tier,
      op_must_read: params.request.director_prefs.op_must_read,
      pitfall_boost: params.request.director_prefs.pitfall_boost,
      filter_low_info: params.request.director_prefs.filter_low_info,
      units: params.request.units.map((u) => ({
        unit_id: u.unit_id,
        unit_kind: u.unit_kind,
        author_id: u.author_id,
        is_anonymous: u.is_anonymous,
        parent_id: u.parent_id ?? null,
        lineage_degraded: u.lineage_degraded,
        media_only_type: u.media_only_type,
        upvotes: u.upvotes,
        published_offset_hours: u.published_offset_hours,
        clean_text: u.clean_text,
        text_sha256: u.text_sha256,
      })),
    };

    const targetUrl = `${this.options.baseUrl.replace(/\/+$/, "")}/internal/v2/streams/plan`;
    const response = await this.fetchImpl(targetUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(anonymousPayload),
    });

    if (!response.ok) {
      throw new Error(`Orchestrator bridge returned HTTP ${response.status}`);
    }

    const rawJson: unknown = await response.json();
    const parsed = BridgeStreamPlanResponseSchema.parse(rawJson);

    if (parsed.status === "ABORTED") {
      return {
        detectedSourceLang: parsed.session_meta.detected_source_lang,
        effectiveTargetLang: parsed.session_meta.effective_target_lang,
        needTranslation: parsed.session_meta.need_translation,
        overrideRejectedReason: parsed.session_meta.override_rejected_reason,
        abortedReason: parsed.abort_reason ?? "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED",
        suppressEmotionsToNeutral: parsed.session_meta.suppress_emotions_to_neutral,
        utterances: [],
      };
    }

    const suppressNeutral = parsed.session_meta.suppress_emotions_to_neutral;
    return {
      detectedSourceLang: parsed.session_meta.detected_source_lang,
      effectiveTargetLang: parsed.session_meta.effective_target_lang,
      needTranslation: parsed.session_meta.need_translation,
      overrideRejectedReason: parsed.session_meta.override_rejected_reason,
      abortedReason: null,
      suppressEmotionsToNeutral: suppressNeutral,
      utterances: parsed.events.map((ev) => ({
        utteranceSeq: ev.utterance_seq,
        chapterId: ev.chapter_id,
        chapterTitle: ev.chapter_title,
        utteranceKind: ev.utterance_kind,
        unitId: ev.unit_id,
        authorId: ev.author_id,
        isAnonymous: ev.is_anonymous,
        isOp: ev.is_op,
        parentAuthorEntityId:
          ev.parent_author_entity_id && ev.parent_author_entity_id.length > 0
            ? ev.parent_author_entity_id
            : null,
        emotion: suppressNeutral ? "NEUTRAL" : ev.emotion,
        pauseBeforeMs: ev.pause_before_ms,
        textSha256: ev.text_sha256,
        synthesizedText: ev.synthesized_text,
      })),
    };
  }
}
