import { z } from "zod";
import {
  EmotionTagSchema,
  type OrchestrateRequest,
  type RegionCode,
  RegionCodeSchema,
  TargetLanguageSchema,
  UtteranceKindSchema,
} from "../../domain/contracts";
import type {
  AnonymousOrchestratorPort,
  OrchestratorSessionMeta,
  OrchestratorSessionPlan,
  OrchestratorStreamEventChunk,
  VerifiedDraftUtterance,
} from "../../ports";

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

const BridgePostAbortedSchema = z.object({
  event: z.literal("post_aborted"),
  reason: z.string(),
});

const BridgePlanCompletedSchema = z.object({
  event: z.literal("plan_completed"),
});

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

function buildAnonymousPayload(params: {
  readonly ephemeralTaskId: string;
  readonly regionCode: RegionCode;
  readonly request: OrchestrateRequest;
}): Record<string, unknown> {
  // ZDR contract: strictly match AnonymousOrchestrateRequest in contracts/internal_orchestrator.proto
  return {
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
}

function mapBridgeSessionMeta(
  meta: z.infer<typeof BridgeSessionMetaSchema>,
): OrchestratorSessionMeta {
  return {
    detectedSourceLang: meta.detected_source_lang,
    effectiveTargetLang: meta.effective_target_lang,
    needTranslation: meta.need_translation,
    overrideRejectedReason: meta.override_rejected_reason,
    suppressEmotionsToNeutral: meta.suppress_emotions_to_neutral,
  };
}

function mapBridgeDraft(
  ev: z.infer<typeof BridgeVerifiedDraftEventSchema>,
  suppressNeutral: boolean,
): VerifiedDraftUtterance {
  return {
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
  };
}

async function* readNdjsonLines(body: ReadableStream<Uint8Array>): AsyncIterable<unknown> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const trimmed = line.trim();
        if (trimmed.length > 0) {
          yield JSON.parse(trimmed) as unknown;
        }
      }
    }
    const tail = (buffer + decoder.decode()).trim();
    if (tail.length > 0) {
      yield JSON.parse(tail) as unknown;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

function parseNdjsonChunk(
  rawObj: unknown,
  suppressNeutral: boolean,
): OrchestratorStreamEventChunk | null {
  if (typeof rawObj !== "object" || rawObj === null) {
    return null;
  }
  const kind = (rawObj as { readonly event?: unknown }).event;
  if (kind === "session_meta") {
    return {
      kind: "session_meta",
      meta: mapBridgeSessionMeta(BridgeSessionMetaSchema.parse(rawObj)),
    };
  }
  if (kind === "post_aborted") {
    return {
      kind: "post_aborted",
      reason: BridgePostAbortedSchema.parse(rawObj).reason,
    };
  }
  if (kind === "verified_draft") {
    return {
      kind: "verified_draft",
      draft: mapBridgeDraft(BridgeVerifiedDraftEventSchema.parse(rawObj), suppressNeutral),
    };
  }
  if (kind === "plan_completed") {
    BridgePlanCompletedSchema.parse(rawObj);
    return { kind: "plan_completed" };
  }
  return null;
}

async function* streamNdjsonBodyChunks(
  body: ReadableStream<Uint8Array>,
): AsyncIterable<OrchestratorStreamEventChunk> {
  let suppressNeutral = false;
  for await (const rawObj of readNdjsonLines(body)) {
    const chunk = parseNdjsonChunk(rawObj, suppressNeutral);
    if (!chunk) {
      continue;
    }
    if (chunk.kind === "session_meta") {
      suppressNeutral = Boolean(chunk.meta.suppressEmotionsToNeutral);
    }
    yield chunk;
  }
}

async function* yieldJsonResponseChunks(
  response: Response,
): AsyncIterable<OrchestratorStreamEventChunk> {
  const parsed = BridgeStreamPlanResponseSchema.parse((await response.json()) as unknown);
  const suppressNeutral = parsed.session_meta.suppress_emotions_to_neutral;
  yield { kind: "session_meta", meta: mapBridgeSessionMeta(parsed.session_meta) };
  if (parsed.status === "ABORTED") {
    yield {
      kind: "post_aborted",
      reason: parsed.abort_reason ?? "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED",
    };
    return;
  }
  for (const ev of parsed.events) {
    yield { kind: "verified_draft", draft: mapBridgeDraft(ev, suppressNeutral) };
  }
  yield { kind: "plan_completed" };
}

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
    const anonymousPayload = buildAnonymousPayload(params);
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
    const suppressNeutral = parsed.session_meta.suppress_emotions_to_neutral;

    if (parsed.status === "ABORTED") {
      return {
        ...mapBridgeSessionMeta(parsed.session_meta),
        abortedReason: parsed.abort_reason ?? "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED",
        utterances: [],
      };
    }

    return {
      ...mapBridgeSessionMeta(parsed.session_meta),
      abortedReason: null,
      utterances: parsed.events.map((ev) => mapBridgeDraft(ev, suppressNeutral)),
    };
  }

  public async *streamPlanAndVerify(params: {
    readonly ephemeralTaskId: string;
    readonly regionCode: RegionCode;
    readonly request: OrchestrateRequest;
  }): AsyncIterable<OrchestratorStreamEventChunk> {
    const anonymousPayload = buildAnonymousPayload(params);
    const targetUrl = `${this.options.baseUrl.replace(/\/+$/, "")}/internal/v2/streams/plan`;
    const response = await this.fetchImpl(targetUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/x-ndjson",
      },
      body: JSON.stringify(anonymousPayload),
    });

    if (!response.ok) {
      throw new Error(`Orchestrator bridge returned HTTP ${response.status}`);
    }

    const contentType = (response.headers.get("content-type") ?? "").toLowerCase();
    if (contentType.includes("ndjson") && response.body) {
      yield* streamNdjsonBodyChunks(response.body);
      return;
    }

    yield* yieldJsonResponseChunks(response);
  }
}
