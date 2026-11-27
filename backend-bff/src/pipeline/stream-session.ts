import { sniffAudioMimeType } from "../domain/audio-format";
import {
  type BffError,
  type CacheDomain,
  type ChapterOpenEvent,
  type OrchestrateRequest,
  type QuotaExhaustedHandoverEvent,
  type RegionCode,
  type Result,
  type StreamEventUnion,
  type SubscriptionTier,
  type TargetLanguageCode,
  type VideoChapterDirectiveEvent,
  getLanguageTier,
  resolveEffectiveCacheDomain,
  validateOutboundSseEvent,
} from "../domain/contracts";
import {
  type PlannedHandoverCandidate,
  buildQuotaExhaustedHandoverEvent,
  computeBillingReceiptKeyHex,
  computePublicAudioCacheKey,
} from "../domain/metering";
import type { RuntimeParams } from "../domain/runtime-params";
import { bytesToHex } from "../domain/sha256";
import { clampPauseMs, sanitizeTtsInputText } from "../domain/tts-sanitizer";
import {
  type ScriptCommentNode,
  SessionVoiceAssigner,
  normalizeCommentSpeakerEntityId,
} from "../domain/voice-assigner";
import type {
  AnonymousOrchestratorPort,
  BillingReceiptRecord,
  DualDomainAudioCachePort,
  ObservabilityPort,
  OrchestratorSessionMeta,
  OrchestratorSessionPlan,
  OrchestratorStreamEventChunk,
  PlannedVoiceUtterance,
  QuotaLedgerPort,
  ResumeSessionPort,
  ResumeSessionRecord,
  TtsSynthesisChunk,
  VerifiedDraftUtterance,
} from "../ports";
import type { HedgedTtsGateway } from "./hedged-tts";
import type { VerifiedGatewayContext } from "./security-gate";

export interface StreamPersistedUtteranceSlice {
  readonly line_seq: number;
  readonly utterance_id: string;
  readonly utterance_kind: PlannedVoiceUtterance["utteranceKind"];
  readonly voice_slot: string;
  readonly emotion: PlannedVoiceUtterance["emotion"];
  readonly pause_before_ms: number;
  readonly display_text: string;
  readonly chapter_title: string;
  readonly voice_used: string;
  readonly provider_used: string;
  readonly mime_type: string;
  readonly duration_ms: number;
  readonly audio_bytes: Uint8Array;
  readonly cache_hit: boolean;
}

export interface StreamSynthesizedPostPayload {
  readonly accountId: string;
  readonly postId: string;
  readonly sourceDomain: string;
  readonly cacheDomain: CacheDomain;
  readonly slices: readonly StreamPersistedUtteranceSlice[];
}

export interface StreamSessionDeps {
  readonly deployRegion: RegionCode;
  readonly edgeOriginUrl: string;
  readonly publicWhitelistDomains: ReadonlySet<string>;
  readonly runtimeParams: RuntimeParams;
  readonly quotaLedger: QuotaLedgerPort;
  readonly orchestrator: AnonymousOrchestratorPort;
  readonly hedgedTtsGateway: HedgedTtsGateway;
  readonly resolveSessionTtsGateway?: (params: {
    readonly regionCode: RegionCode;
    readonly subscriptionTier: SubscriptionTier;
    readonly targetLang: TargetLanguageCode;
  }) => Promise<HedgedTtsGateway> | HedgedTtsGateway;
  readonly audioCache: DualDomainAudioCachePort;
  readonly resumeSessions: ResumeSessionPort;
  readonly observability: ObservabilityPort;
  readonly onStreamSynthesizedPost?: (payload: StreamSynthesizedPostPayload) => void;
  readonly nowEpochMs: () => number;
  readonly trackBackgroundTask: (task: Promise<void>) => void;
}

function randomHex(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToHex(bytes);
}

async function derivePrivateSessionKeyBytes(
  regionCode: RegionCode,
  ephemeralTaskId: string,
): Promise<Uint8Array> {
  const ikm = new Uint8Array(32);
  const salt = new Uint8Array(16);
  crypto.getRandomValues(ikm);
  crypto.getRandomValues(salt);
  const baseKey = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const info = new TextEncoder().encode(`pcr-priv-key-v26|${regionCode}|${ephemeralTaskId}`);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info },
    baseKey,
    256,
  );
  return new Uint8Array(bits);
}

function encodeSseFrame(event: StreamEventUnion): Result<Uint8Array, string> {
  const validated = validateOutboundSseEvent(event);
  if (!validated.ok) {
    return validated;
  }
  const frame = `event: ${validated.value.event}\ndata: ${JSON.stringify(validated.value)}\n\n`;
  return { ok: true, value: new TextEncoder().encode(frame) };
}

function createSseEventPusher(
  controller: ReadableStreamDefaultController<Uint8Array>,
  isCancelled: () => boolean,
  recordedEvents: { afterUtteranceSeq: number; event: StreamEventUnion }[],
): (afterUtteranceSeq: number, event: StreamEventUnion) => boolean {
  return (afterUtteranceSeq: number, event: StreamEventUnion): boolean => {
    if (isCancelled()) {
      return false;
    }
    const encoded = encodeSseFrame(event);
    if (!encoded.ok) {
      return false;
    }
    controller.enqueue(encoded.value);
    recordedEvents.push({ afterUtteranceSeq, event });
    return true;
  };
}

function mapVideoDirective(
  mode: OrchestrateRequest["video_chapter"]["video_chapter_mode"],
): VideoChapterDirectiveEvent["directive"] {
  if (mode === "NATIVE_TRACK") {
    return "PLAY_NATIVE_TRACK";
  }
  return mode;
}

function resolveRegionWatermarkProfile(regionCode: RegionCode): string {
  return regionCode === "CN-Region" ? "CN-Region:watermark_v26" : "Global-Region:disclosure";
}

function extractLangCandidates(request: OrchestrateRequest): TargetLanguageCode[] {
  const set = new Set<TargetLanguageCode>([
    request.language_prefs.target_lang,
    ...request.language_prefs.passthrough_langs,
  ]);
  return [...set];
}

function resolveBridgeHostText(targetLang: TargetLanguageCode): string {
  return targetLang.startsWith("zh-")
    ? "接下来继续听另一位参与者的补充视角。"
    : "Let us hear another participant perspective from the thread.";
}

function buildScriptCommentNodes(
  request: OrchestrateRequest,
  plan: OrchestratorSessionPlan,
): ScriptCommentNode[] {
  const unitMap = new Map(request.units.map((u) => [u.unit_id, u]));
  const commentNodes: ScriptCommentNode[] = [];
  let precededByHostOrOp = true;

  for (const draft of plan.utterances) {
    if (draft.utteranceKind === "HOST_TRANSITION" || draft.utteranceKind === "MEDIA_NOTICE") {
      precededByHostOrOp = true;
      continue;
    }
    const isDegraded = unitMap.get(draft.unitId)?.lineage_degraded ?? false;
    commentNodes.push({
      unitId: draft.unitId,
      authorId: draft.authorId,
      isAnonymous: draft.isAnonymous,
      isOp: draft.isOp,
      parentAuthorEntityId: isDegraded ? null : draft.parentAuthorEntityId,
      precededByHostOrOp,
    });
    precededByHostOrOp = draft.isOp && !draft.isAnonymous;
  }

  return commentNodes;
}

function buildBridgeUtterance(
  seq: number,
  draft: VerifiedDraftUtterance,
  targetLang: TargetLanguageCode,
  pauseTurnMs: number,
): PlannedVoiceUtterance {
  return {
    utteranceSeq: seq,
    utteranceId: `utt_${seq}_bridge`,
    chapterId: draft.chapterId,
    chapterTitle: draft.chapterTitle,
    utteranceKind: "HOST_TRANSITION",
    unitId: draft.unitId,
    voiceSlot: "HOST_PRIMARY",
    emotion: "NEUTRAL",
    pauseBeforeMs: pauseTurnMs,
    textSha256: draft.textSha256,
    synthesizedText: resolveBridgeHostText(targetLang),
  };
}

function buildVoiceAssignedPlan(
  request: OrchestrateRequest,
  plan: OrchestratorSessionPlan,
  runtimeParams: RuntimeParams,
  observability: ObservabilityPort,
  options?: {
    readonly startingSeq?: number;
    readonly initialLastNetizenSlot?: string | null;
  },
): PlannedVoiceUtterance[] {
  const commentNodes = buildScriptCommentNodes(request, plan);
  const assigner = new SessionVoiceAssigner(request.post_id, runtimeParams.synthesis.k_voice);
  const { entitySlotMap, insertHostBridgeBeforeUnitIds } =
    assigner.assignSessionVoices(commentNodes);
  const clampToNeutral = getLanguageTier(plan.effectiveTargetLang) === "TIER_2";

  const result: PlannedVoiceUtterance[] = [];
  let seq = options?.startingSeq ?? 1;
  let lastNetizenSlot: string | null = options?.initialLastNetizenSlot ?? null;

  for (const draft of plan.utterances) {
    const isHostOrMedia =
      draft.utteranceKind === "HOST_TRANSITION" || draft.utteranceKind === "MEDIA_NOTICE";
    const voiceSlot = resolveDraftVoiceSlot(draft, entitySlotMap);
    const crossBoundaryCollision =
      !isHostOrMedia &&
      voiceSlot !== "OP_DEDICATED" &&
      lastNetizenSlot !== null &&
      lastNetizenSlot === voiceSlot;
    if (
      !isHostOrMedia &&
      (insertHostBridgeBeforeUnitIds.has(draft.unitId) || crossBoundaryCollision)
    ) {
      result.push(
        buildBridgeUtterance(
          seq,
          draft,
          plan.effectiveTargetLang,
          runtimeParams.synthesis.pause_turn_ms,
        ),
      );
      seq += 1;
      lastNetizenSlot = null;
    }

    lastNetizenSlot = trackAdjacentNetizenSlot(
      isHostOrMedia,
      voiceSlot,
      lastNetizenSlot,
      observability,
    );

    result.push({
      utteranceSeq: seq,
      utteranceId: `utt_${seq}_${draft.unitId}`,
      chapterId: draft.chapterId,
      chapterTitle: draft.chapterTitle,
      utteranceKind: draft.utteranceKind,
      unitId: draft.unitId,
      voiceSlot,
      emotion: clampToNeutral ? "NEUTRAL" : draft.emotion,
      pauseBeforeMs: clampPauseMs(draft.pauseBeforeMs, runtimeParams.synthesis.t_sil_max_ms),
      textSha256: draft.textSha256,
      synthesizedText: draft.synthesizedText,
    });
    seq += 1;
  }

  return result;
}

interface UtteranceLoopState {
  publicCacheKeys: string[];
  utteranceIds: string[];
  persistedSlices: StreamPersistedUtteranceSlice[];
  billedDurationMs: number;
  firstAudioRecorded: boolean;
  openChapterId: string | null;
  chapterIndex: number;
  completedWithoutFallback: boolean;
  cloudSynthesisTerminal: boolean;
  handoverEvent: QuotaExhaustedHandoverEvent | null;
  /** Items are skipped (not synthesized) until one belongs to this unit; null once reached. */
  skipUntilUnitId: string | null;
  /** Items passed over before the start unit, synthesized after the rest to fill the gap. */
  skippedItems: PlannedVoiceUtterance[];
}

/** How long a resume waits for the stream it replaces to stop and save its record. */
const RESUME_HANDOFF_WAIT_MS = 15_000;

/**
 * A jump within a session: pending items in plan order, starting at the first one that belongs
 * to the start unit or a later unit, then the earlier ones. Without a usable start unit the
 * pending items keep their order, so a plain reconnect is unchanged.
 */
export function rotatePendingToStartUnit(
  pendingItems: readonly PlannedVoiceUtterance[],
  startUnitId: string | null | undefined,
  unitOrder: readonly string[],
): PlannedVoiceUtterance[] {
  const targetIdx = startUnitId ? unitOrder.indexOf(startUnitId) : -1;
  if (targetIdx < 0) {
    return [...pendingItems];
  }
  const sorted = [...pendingItems].sort((a, b) => a.utteranceSeq - b.utteranceSeq);
  const pivot = sorted.findIndex((item) => unitOrder.indexOf(item.unitId) >= targetIdx);
  if (pivot < 0) {
    return [...pendingItems];
  }
  return [...sorted.slice(pivot), ...sorted.slice(0, pivot)];
}

/** The requested start unit, or null when absent or not part of this post (play from the top). */
export function resolveStartUnitId(request: OrchestrateRequest): string | null {
  const startUnitId = request.start_unit_id;
  if (!startUnitId) {
    return null;
  }
  return request.units.some((u) => u.unit_id === startUnitId) ? startUnitId : null;
}

function isUtteranceReadyEvent(
  ev: StreamEventUnion,
): ev is Extract<StreamEventUnion, { readonly event: "utterance_ready" }> {
  return ev.event === "utterance_ready";
}

function isUtteranceForUnit(ev: StreamEventUnion, unitId: string): boolean {
  if (!isUtteranceReadyEvent(ev) || ev.utterance_kind === "HOST_TRANSITION") {
    return false;
  }
  return ev.unit_id === unitId;
}

function areUtterancesInAscendingSeq(events: readonly StreamEventUnion[]): boolean {
  let prevSeq = 0;
  for (const ev of events) {
    if (!isUtteranceReadyEvent(ev)) {
      continue;
    }
    if (ev.utterance_seq < prevSeq) {
      return false;
    }
    prevSeq = ev.utterance_seq;
  }
  return true;
}

interface PartitionedCachedEvents {
  readonly opening: StreamEventUnion[];
  readonly chapterById: Map<string, ChapterOpenEvent>;
  readonly utterances: Extract<StreamEventUnion, { readonly event: "utterance_ready" }>[];
  readonly lastCheckpoint: StreamEventUnion | null;
}

function partitionCachedEvents(events: readonly StreamEventUnion[]): PartitionedCachedEvents {
  const opening: StreamEventUnion[] = [];
  const chapterById = new Map<string, ChapterOpenEvent>();
  const utterances: Extract<StreamEventUnion, { readonly event: "utterance_ready" }>[] = [];
  let lastCheckpoint: StreamEventUnion | null = null;

  for (const ev of events) {
    if (ev.event === "session_meta" || ev.event === "video_chapter_directive") {
      opening.push(ev);
    } else if (ev.event === "chapter_open") {
      chapterById.set(ev.chapter_id, ev);
    } else if (isUtteranceReadyEvent(ev)) {
      utterances.push(ev);
    } else if (ev.event === "metering_checkpoint") {
      lastCheckpoint = ev;
    }
  }
  return { opening, chapterById, utterances, lastCheckpoint };
}

function rebuildOrderedCachedEvents(parts: PartitionedCachedEvents): StreamEventUnion[] {
  const sortedUtterances = [...parts.utterances].sort((a, b) => a.utterance_seq - b.utterance_seq);
  const ordered: StreamEventUnion[] = [...parts.opening];
  let openChapterId: string | null = null;
  for (const utt of sortedUtterances) {
    if (utt.chapter_id !== openChapterId) {
      const chEv = parts.chapterById.get(utt.chapter_id);
      if (chEv) {
        ordered.push(chEv);
      }
      openChapterId = utt.chapter_id;
    }
    ordered.push(utt);
  }
  if (parts.lastCheckpoint) {
    ordered.push(parts.lastCheckpoint);
  }
  return ordered;
}

function canonicalizeCachedEventsInPlanOrder(
  events: readonly StreamEventUnion[],
): StreamEventUnion[] {
  if (areUtterancesInAscendingSeq(events)) {
    return [...events];
  }
  return rebuildOrderedCachedEvents(partitionCachedEvents(events));
}

function findMatchingChapterOpen(
  prefixEvents: readonly StreamEventUnion[],
  chapterId: string,
): ChapterOpenEvent | null {
  let lastAny: ChapterOpenEvent | null = null;
  for (const ev of prefixEvents) {
    if (ev.event !== "chapter_open") {
      continue;
    }
    lastAny = ev;
    if (ev.chapter_id === chapterId) {
      return ev;
    }
  }
  return lastAny;
}

export function sliceCachedEventsForStartUnit(
  events: readonly StreamEventUnion[],
  startUnitId: string | null,
): StreamEventUnion[] {
  const canonical = canonicalizeCachedEventsInPlanOrder(events);
  if (!startUnitId) {
    return canonical;
  }
  const targetIdx = canonical.findIndex((ev) => isUtteranceForUnit(ev, startUnitId));
  if (targetIdx < 0) {
    return canonical;
  }
  const targetEvent = canonical[targetIdx];
  if (!targetEvent || !isUtteranceReadyEvent(targetEvent)) {
    return canonical;
  }
  const prefix = canonical.slice(0, targetIdx);
  const opening = prefix.filter(
    (ev) => ev.event === "session_meta" || ev.event === "video_chapter_directive",
  );
  const targetChapter = findMatchingChapterOpen(prefix, targetEvent.chapter_id);
  return [...opening, ...(targetChapter ? [targetChapter] : []), ...canonical.slice(targetIdx)];
}

function mapPlannedToHandoverCandidates(
  items: readonly PlannedVoiceUtterance[],
): PlannedHandoverCandidate[] {
  return items.map((rem) => ({
    unitId: rem.unitId,
    utteranceKind: rem.utteranceKind,
    textSha256: rem.textSha256,
    synthesizedText: rem.synthesizedText,
  }));
}

function resolveLastEmittedUtteranceSeq(
  sessionEvents: readonly {
    readonly afterUtteranceSeq: number;
    readonly event: StreamEventUnion;
  }[],
): number {
  let maxSeq = 0;
  for (const entry of sessionEvents) {
    if (entry.event.event === "utterance_ready" && entry.event.utterance_seq > maxSeq) {
      maxSeq = entry.event.utterance_seq;
    }
  }
  return maxSeq;
}

/** True when the item lies before the requested start unit and must not be synthesized. */
function skipsBeforeStartUnit(item: PlannedVoiceUtterance, state: UtteranceLoopState): boolean {
  if (state.skipUntilUnitId === null) {
    return false;
  }
  if (item.unitId === state.skipUntilUnitId) {
    state.skipUntilUnitId = null;
    return false;
  }
  state.skippedItems.push(item);
  return true;
}

function isFastTrackChapterDraft(draft: VerifiedDraftUtterance): boolean {
  return draft.chapterId === "ch_00" || draft.chapterId === "ch_01";
}

function assignSingleFastTrackItem(params: {
  readonly seq: number;
  readonly draft: VerifiedDraftUtterance;
  readonly postId: string;
  readonly plan: OrchestratorSessionPlan;
  readonly runtimeParams: RuntimeParams;
}): { readonly item: PlannedVoiceUtterance; readonly nextLastNetizenSlot: string | null } {
  const { draft, runtimeParams } = params;
  const clampToNeutral = getLanguageTier(params.plan.effectiveTargetLang) === "TIER_2";
  const isHostOrMedia =
    draft.utteranceKind === "HOST_TRANSITION" || draft.utteranceKind === "MEDIA_NOTICE";

  let voiceSlot = "HOST_PRIMARY";
  let nextLastNetizenSlot: string | null = null;
  if (!isHostOrMedia) {
    const entityId = normalizeCommentSpeakerEntityId({
      unitId: draft.unitId,
      authorId: draft.authorId,
      isAnonymous: draft.isAnonymous,
      isOp: draft.isOp,
    });
    if (entityId.startsWith("op_")) {
      voiceSlot = "OP_DEDICATED";
    } else {
      const assigner = new SessionVoiceAssigner(params.postId, runtimeParams.synthesis.k_voice);
      const assigned = assigner.assignSessionVoices([
        {
          unitId: draft.unitId,
          authorId: draft.authorId,
          isAnonymous: draft.isAnonymous,
          isOp: draft.isOp,
          parentAuthorEntityId: null,
          precededByHostOrOp: true,
        },
      ]);
      voiceSlot = assigned.entitySlotMap.get(entityId) ?? "NETIZEN_SLOT_0";
      nextLastNetizenSlot = voiceSlot;
    }
  }

  return {
    item: {
      utteranceSeq: params.seq,
      utteranceId: `utt_${params.seq}_${draft.unitId}`,
      chapterId: draft.chapterId,
      chapterTitle: draft.chapterTitle,
      utteranceKind: draft.utteranceKind,
      unitId: draft.unitId,
      voiceSlot,
      emotion: clampToNeutral ? "NEUTRAL" : draft.emotion,
      pauseBeforeMs: clampPauseMs(draft.pauseBeforeMs, runtimeParams.synthesis.t_sil_max_ms),
      textSha256: draft.textSha256,
      synthesizedText: draft.synthesizedText,
    },
    nextLastNetizenSlot,
  };
}

function buildPlanFromSessionMeta(
  meta: OrchestratorSessionMeta,
  abortedReason: string | null,
): OrchestratorSessionPlan {
  return {
    detectedSourceLang: meta.detectedSourceLang,
    effectiveTargetLang: meta.effectiveTargetLang,
    needTranslation: meta.needTranslation,
    overrideRejectedReason: meta.overrideRejectedReason,
    abortedReason,
    ...(meta.suppressEmotionsToNeutral !== undefined
      ? { suppressEmotionsToNeutral: meta.suppressEmotionsToNeutral }
      : {}),
    utterances: [],
  };
}

async function readFastTrackHead(iterator: AsyncIterator<OrchestratorStreamEventChunk>): Promise<{
  readonly meta: OrchestratorSessionMeta;
  readonly firstAfterMeta: OrchestratorStreamEventChunk | null;
}> {
  let meta: OrchestratorSessionMeta | null = null;
  while (true) {
    const step = await iterator.next();
    if (step.done) {
      break;
    }
    const chunk = step.value;
    if (chunk.kind === "session_meta") {
      meta = chunk.meta;
      continue;
    }
    if (!meta) {
      meta = {
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        overrideRejectedReason: null,
      };
    }
    return { meta, firstAfterMeta: chunk };
  }
  return {
    meta: meta ?? {
      detectedSourceLang: "zh-CN",
      effectiveTargetLang: "zh-CN",
      needTranslation: false,
      overrideRejectedReason: null,
    },
    firstAfterMeta: null,
  };
}

async function collectRemainingStreamDrafts(
  iterator: AsyncIterator<OrchestratorStreamEventChunk>,
  initialDrafts: readonly VerifiedDraftUtterance[],
  initialChunk: OrchestratorStreamEventChunk | null,
): Promise<{
  readonly drafts: VerifiedDraftUtterance[];
  readonly postAborted: boolean;
}> {
  const drafts = [...initialDrafts];
  let chunk: OrchestratorStreamEventChunk | null = initialChunk;
  while (chunk !== null) {
    if (chunk.kind === "post_aborted") {
      return { drafts, postAborted: true };
    }
    if (chunk.kind === "plan_completed") {
      return { drafts, postAborted: false };
    }
    if (chunk.kind === "verified_draft") {
      drafts.push(chunk.draft);
    }
    const nextStep = await iterator.next();
    chunk = nextStep.done ? null : nextStep.value;
  }
  return { drafts, postAborted: false };
}

function trackAdjacentNetizenSlot(
  isHostOrMedia: boolean,
  voiceSlot: string,
  lastNetizenSlot: string | null,
  observability: ObservabilityPort,
): string | null {
  if (isHostOrMedia || voiceSlot === "OP_DEDICATED") {
    return null;
  }
  if (lastNetizenSlot === voiceSlot) {
    observability.incrementCounter("adjacent_speaker_voice_collision_total");
  }
  return voiceSlot;
}

function resolveDraftVoiceSlot(
  draft: VerifiedDraftUtterance,
  entitySlotMap: ReadonlyMap<string, string>,
): string {
  if (draft.utteranceKind === "HOST_TRANSITION" || draft.utteranceKind === "MEDIA_NOTICE") {
    return "HOST_PRIMARY";
  }
  const entityId = normalizeCommentSpeakerEntityId({
    unitId: draft.unitId,
    authorId: draft.authorId,
    isAnonymous: draft.isAnonymous,
    isOp: draft.isOp,
  });
  return entitySlotMap.get(entityId) ?? "NETIZEN_SLOT_0";
}

function buildUtteranceReadyEvent(
  item: PlannedVoiceUtterance,
  streamUrl: string,
  chunk: TtsSynthesisChunk,
): StreamEventUnion {
  const audioDescriptor = {
    stream_url: streamUrl,
    duration_ms: chunk.durationMs,
    audio_sha256: chunk.audioSha256,
  };

  switch (item.utteranceKind) {
    case "SAME_LANG_VERBATIM":
      return {
        event: "utterance_ready",
        utterance_seq: item.utteranceSeq,
        utterance_id: item.utteranceId,
        chapter_id: item.chapterId,
        utterance_kind: "SAME_LANG_VERBATIM",
        unit_id: item.unitId,
        text_sha256: item.textSha256,
        voice_slot: item.voiceSlot,
        emotion: item.emotion,
        pause_before_ms: item.pauseBeforeMs,
        audio_descriptor: audioDescriptor,
      };
    case "CROSS_LANG_TRANSLATED":
      return {
        event: "utterance_ready",
        utterance_seq: item.utteranceSeq,
        utterance_id: item.utteranceId,
        chapter_id: item.chapterId,
        utterance_kind: "CROSS_LANG_TRANSLATED",
        unit_id: item.unitId,
        source_text_sha256: item.textSha256,
        translated_tts_text: item.synthesizedText,
        voice_slot: item.voiceSlot,
        emotion: item.emotion,
        pause_before_ms: item.pauseBeforeMs,
        audio_descriptor: audioDescriptor,
      };
    case "HOST_TRANSITION":
      return {
        event: "utterance_ready",
        utterance_seq: item.utteranceSeq,
        utterance_id: item.utteranceId,
        chapter_id: item.chapterId,
        utterance_kind: "HOST_TRANSITION",
        voice_slot: item.voiceSlot,
        emotion: item.emotion,
        pause_before_ms: item.pauseBeforeMs,
        host_text: (item.synthesizedText.trim() || "...").slice(0, 300),
        audio_descriptor: audioDescriptor,
      };
    case "MEDIA_NOTICE":
      return {
        event: "utterance_ready",
        utterance_seq: item.utteranceSeq,
        utterance_id: item.utteranceId,
        chapter_id: item.chapterId,
        utterance_kind: "MEDIA_NOTICE",
        unit_id: item.unitId,
        voice_slot: item.voiceSlot,
        emotion: item.emotion,
        pause_before_ms: item.pauseBeforeMs,
        notice_text: item.synthesizedText,
        audio_descriptor: audioDescriptor,
      };
  }
}

export class StreamOrchestrationService {
  /** Streams still running per session, so a resume can wait for the one it replaces. */
  private readonly activeRuns = new Map<string, Promise<void>>();
  /** Serializes concurrent resume entry setup per session so two resumes cannot race. */
  private readonly resumeInitLocks = new Map<string, Promise<void>>();

  constructor(private readonly deps: StreamSessionDeps) {}

  private async withResumeInitLock<T>(ephemeralTaskId: string, fn: () => Promise<T>): Promise<T> {
    const previous = this.resumeInitLocks.get(ephemeralTaskId) ?? Promise.resolve();
    let releaseCurrent = (): void => undefined;
    const current = new Promise<void>((resolve) => {
      releaseCurrent = resolve;
    });
    const chained = previous.then(() => current);
    this.resumeInitLocks.set(ephemeralTaskId, chained);
    await previous;
    try {
      return await fn();
    } finally {
      releaseCurrent();
      if (this.resumeInitLocks.get(ephemeralTaskId) === chained) {
        this.resumeInitLocks.delete(ephemeralTaskId);
      }
    }
  }

  private async trackRun(ephemeralTaskId: string, run: () => Promise<void>): Promise<void> {
    const running = run();
    this.activeRuns.set(ephemeralTaskId, running);
    try {
      await running;
    } finally {
      if (this.activeRuns.get(ephemeralTaskId) === running) {
        this.activeRuns.delete(ephemeralTaskId);
      }
    }
  }

  /**
   * A jump reconnects while the previous stream of the session may still be stopping; its final
   * save holds the items still pending, so the resume reads the record only after it.
   */
  private async awaitPreviousRun(ephemeralTaskId: string): Promise<void> {
    const running = this.activeRuns.get(ephemeralTaskId);
    if (!running) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, RESUME_HANDOFF_WAIT_MS);
    });
    await Promise.race([running.catch(() => undefined), timeout]);
    clearTimeout(timer);
  }

  public async handleOrchestrate(
    context: VerifiedGatewayContext,
    request: OrchestrateRequest,
    requestOrigin?: string,
  ): Promise<Result<Response, BffError>> {
    const effectiveOriginUrl = requestOrigin ?? this.deps.edgeOriginUrl;
    const resumeTaskId = request.resume_cursor?.ephemeral_task_id;
    if (resumeTaskId && resumeTaskId.length > 0) {
      return this.handleResumeSession(
        context,
        resumeTaskId,
        request.resume_cursor?.last_ack_utterance_seq ?? 0,
        effectiveOriginUrl,
        request,
      );
    }

    const effectiveCacheDomain = resolveEffectiveCacheDomain(
      request.client_cache_domain,
      request.source_domain,
      this.deps.publicWhitelistDomains,
    );

    const relistenResponse = await this.tryServeRelistenFromReceipt(
      context,
      request,
      effectiveCacheDomain,
    );
    if (relistenResponse) {
      return { ok: true, value: relistenResponse };
    }

    const quotaCheck = await this.deps.quotaLedger.precheckAndIncrementDaily(
      context.principal.userId,
      context.principal.subscriptionTier,
    );
    if (!quotaCheck.allowed) {
      return this.mapQuotaRejectError(quotaCheck.rejectCode, context.traceId);
    }

    return this.startNewSynthesizedStream(
      context,
      request,
      effectiveCacheDomain,
      effectiveOriginUrl,
    );
  }

  private mapQuotaRejectError(
    rejectCode: "QUOTA_EXHAUSTED" | "DAILY_FUP_EXCEEDED" | undefined,
    traceId: string,
  ): Result<never, BffError> {
    if (rejectCode === "DAILY_FUP_EXCEEDED") {
      return {
        ok: false,
        error: {
          status: 429,
          error_code: "DAILY_FUP_EXCEEDED",
          message: "Daily Fair Use Policy limit exceeded.",
          trace_id: traceId,
        },
      };
    }
    return {
      ok: false,
      error: {
        status: 402,
        error_code: "QUOTA_EXHAUSTED",
        message: "Monthly synthesis quota exhausted.",
        trace_id: traceId,
      },
    };
  }

  private async handleResumeSession(
    context: VerifiedGatewayContext,
    ephemeralTaskId: string,
    lastAckSeq: number,
    effectiveOriginUrl: string,
    request: OrchestrateRequest,
  ): Promise<Result<Response, BffError>> {
    return this.withResumeInitLock(ephemeralTaskId, () =>
      this.executeSerializedResumeSession(
        context,
        ephemeralTaskId,
        lastAckSeq,
        effectiveOriginUrl,
        request,
      ),
    );
  }

  private async executeSerializedResumeSession(
    context: VerifiedGatewayContext,
    ephemeralTaskId: string,
    lastAckSeq: number,
    effectiveOriginUrl: string,
    request: OrchestrateRequest,
  ): Promise<Result<Response, BffError>> {
    await this.awaitPreviousRun(ephemeralTaskId);
    const found = await this.deps.resumeSessions.getSessionForResume(
      ephemeralTaskId,
      context.principal.accountScopeHash,
      this.deps.nowEpochMs(),
    );
    if (!found.ok) {
      return this.mapResumeLookupError(found.error, context.traceId);
    }

    const session = found.value;
    this.deps.observability.emitLog({
      timestamp_ms: this.deps.nowEpochMs(),
      trace_id: context.traceId,
      region_code: context.regionCode,
      ephemeral_task_id: ephemeralTaskId,
      event_type: "stream_resumed",
      status_code: 200,
      effective_cache_domain: session.cacheDomain,
    });

    const remainingEvents = session.sessionEvents
      .filter((entry) => entry.afterUtteranceSeq > lastAckSeq)
      .map((entry) => entry.event);

    if (session.cloud_synthesis_terminal) {
      const hasHandover = remainingEvents.some((ev) => ev.event === "quota_exhausted_handover");
      const terminalEvents =
        session.handover_event && !hasHandover
          ? [...remainingEvents, session.handover_event]
          : remainingEvents;
      return { ok: true, value: this.buildStaticSseResponse(terminalEvents) };
    }
    const pendingItems = rotatePendingToStartUnit(
      session.pendingItems ?? [],
      request.start_unit_id,
      request.units.map((u) => u.unit_id),
    );

    if (pendingItems.length === 0) {
      return { ok: true, value: this.buildStaticSseResponse(remainingEvents) };
    }

    const remainingQuotaMs = await this.deps.quotaLedger.getRemainingQuotaMs(
      context.principal.userId,
      context.principal.subscriptionTier,
    );
    if (remainingQuotaMs <= 0) {
      return this.lockExhaustedSessionOnResume(session, remainingEvents, pendingItems);
    }

    return {
      ok: true,
      value: this.buildResumeContinuationStream(
        context,
        session,
        remainingEvents,
        pendingItems,
        effectiveOriginUrl,
      ),
    };
  }

  private mapResumeLookupError(
    error: "PRIVATE_CACHE_FORBIDDEN" | "RESUME_SESSION_EXPIRED",
    traceId: string,
  ): Result<never, BffError> {
    if (error === "PRIVATE_CACHE_FORBIDDEN") {
      this.deps.observability.incrementCounter("private_cache_cross_access_total");
      return {
        ok: false,
        error: {
          status: 403,
          error_code: "PRIVATE_CACHE_FORBIDDEN",
          message: "Cross-account access to private session is strictly prohibited.",
          trace_id: traceId,
        },
      };
    }
    return {
      ok: false,
      error: {
        status: 410,
        error_code: "RESUME_SESSION_EXPIRED",
        message: "Resume session has expired or been erased.",
        trace_id: traceId,
      },
    };
  }

  private async lockExhaustedSessionOnResume(
    session: ResumeSessionRecord,
    remainingEvents: readonly StreamEventUnion[],
    pendingItems: readonly PlannedVoiceUtterance[],
  ): Promise<Result<Response, BffError>> {
    const completedSeq = resolveLastEmittedUtteranceSeq(session.sessionEvents);
    const handover = buildQuotaExhaustedHandoverEvent(
      completedSeq,
      mapPlannedToHandoverCandidates(pendingItems),
    );
    const updatedEvents = [
      ...session.sessionEvents,
      { afterUtteranceSeq: completedSeq, event: handover },
    ];
    await this.deps.resumeSessions.saveSession({
      ...session,
      sessionEvents: updatedEvents,
      cloud_synthesis_terminal: true,
      handover_event: handover,
      pendingItems: [],
      completed: false,
    });
    return { ok: true, value: this.buildStaticSseResponse([...remainingEvents, handover]) };
  }

  private buildResumeContinuationStream(
    context: VerifiedGatewayContext,
    session: ResumeSessionRecord,
    remainingEvents: readonly StreamEventUnion[],
    pendingItems: readonly PlannedVoiceUtterance[],
    effectiveOriginUrl: string,
  ): Response {
    let cancelled = false;
    const service = this;

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        await service.trackRun(session.ephemeralTaskId, () =>
          service.executeResumeContinuation({
            controller,
            isCancelled: () => cancelled,
            context,
            session,
            remainingEvents,
            pendingItems,
            effectiveOriginUrl,
          }),
        );
      },
      cancel() {
        cancelled = true;
      },
    });

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
      },
    });
  }

  private enqueueStaticEvents(
    controller: ReadableStreamDefaultController<Uint8Array>,
    events: readonly StreamEventUnion[],
    isCancelled: () => boolean,
  ): void {
    for (const ev of events) {
      const encoded = encodeSseFrame(ev);
      if (encoded.ok && !isCancelled()) {
        controller.enqueue(encoded.value);
      }
    }
  }

  private async executeResumeContinuation(params: {
    readonly controller: ReadableStreamDefaultController<Uint8Array>;
    readonly isCancelled: () => boolean;
    readonly context: VerifiedGatewayContext;
    readonly session: ResumeSessionRecord;
    readonly remainingEvents: readonly StreamEventUnion[];
    readonly pendingItems: readonly PlannedVoiceUtterance[];
    readonly effectiveOriginUrl: string;
  }): Promise<void> {
    this.enqueueStaticEvents(params.controller, params.remainingEvents, params.isCancelled);

    const recorded = [...params.session.sessionEvents];
    const pushEvent = createSseEventPusher(params.controller, params.isCancelled, recorded);
    const targetLang = params.session.effectiveTargetLang ?? "zh-CN";
    const sessionTtsGateway = await this.resolveGatewayForSession(params.context, targetLang);

    const loopRes = await this.streamUtteranceLoop(
      {
        isCancelled: params.isCancelled,
        context: params.context,
        effectiveCacheDomain: params.session.cacheDomain,
        effectiveOriginUrl: params.effectiveOriginUrl,
        sessionTtsGateway,
        ephemeralTaskId: params.session.ephemeralTaskId,
        plan: {
          detectedSourceLang: targetLang,
          effectiveTargetLang: targetLang,
          needTranslation: params.session.needTranslation ?? false,
          overrideRejectedReason: null,
          utterances: [],
        },
        plannedItems: params.pendingItems,
        sessionDerivedKeyBytes: params.session.sessionDerivedKeyBytes ?? new Uint8Array(0),
        requestStartMs: this.deps.nowEpochMs(),
        initialBilledDurationMs: params.session.billedDurationMsSoFar ?? 0,
        initialOpenChapterId: params.session.openChapterId ?? null,
        initialChapterIndex: params.session.chapterIndex ?? 0,
      },
      pushEvent,
    );

    await this.deps.resumeSessions.saveSession({
      ...params.session,
      sessionEvents: recorded,
      openChapterId: loopRes.openChapterId,
      chapterIndex: loopRes.chapterIndex,
      billedDurationMsSoFar: loopRes.billedDurationMs,
      cloud_synthesis_terminal: loopRes.cloudSynthesisTerminal,
      handover_event: loopRes.handoverEvent,
      pendingItems: loopRes.cloudSynthesisTerminal ? [] : loopRes.remainingItems,
      completed:
        !loopRes.cloudSynthesisTerminal &&
        loopRes.completedWithoutFallback &&
        !params.isCancelled(),
    });

    if (!params.isCancelled()) {
      params.controller.close();
    }
  }

  private async tryServeRelistenFromReceipt(
    context: VerifiedGatewayContext,
    request: OrchestrateRequest,
    effectiveCacheDomain: CacheDomain,
  ): Promise<Response | null> {
    const candidates = extractLangCandidates(request);
    for (const candidateLang of candidates) {
      const receiptKey = computeBillingReceiptKeyHex({
        userId: context.principal.userId,
        orchestrateRequest: request,
        effectiveTargetLang: candidateLang,
      });
      const receipt = await this.deps.quotaLedger.getBillingReceipt(receiptKey);
      if (!receipt || receipt.cacheDomain !== effectiveCacheDomain) {
        continue;
      }
      const alive = await this.isReceiptAudioAlive(receipt, effectiveCacheDomain);
      if (!alive) {
        continue;
      }
      return this.buildRelistenResponse(context, receipt, resolveStartUnitId(request));
    }
    return null;
  }

  private async isReceiptAudioAlive(
    receipt: BillingReceiptRecord,
    cacheDomain: CacheDomain,
  ): Promise<boolean> {
    if (cacheDomain === "PUBLIC") {
      if (receipt.publicCacheKeys.length === 0) {
        return false;
      }
      for (const key of receipt.publicCacheKeys) {
        if (!(await this.deps.audioCache.hasPublicSlice(key))) {
          return false;
        }
      }
      return true;
    }
    if (receipt.utteranceIds.length === 0) {
      return false;
    }
    return this.deps.audioCache.hasAlivePrivateSessionSlices(
      receipt.ephemeralTaskId,
      receipt.utteranceIds,
      this.deps.nowEpochMs(),
    );
  }

  private async buildRelistenResponse(
    context: VerifiedGatewayContext,
    receipt: BillingReceiptRecord,
    startUnitId: string | null,
  ): Promise<Response> {
    const startMs = this.deps.nowEpochMs();
    const remainingQuotaMs = await this.deps.quotaLedger.getRemainingQuotaMs(
      context.principal.userId,
      context.principal.subscriptionTier,
    );

    const slicedEvents = sliceCachedEventsForStartUnit(receipt.cachedEvents, startUnitId);
    const replayEvents: StreamEventUnion[] = slicedEvents.map((ev) =>
      ev.event === "metering_checkpoint"
        ? {
            event: "metering_checkpoint",
            billed_standard_duration_ms: 0,
            remaining_quota_ms: remainingQuotaMs,
          }
        : ev,
    );

    const ttfaMs = Math.max(1, this.deps.nowEpochMs() - startMs);
    this.deps.observability.recordHistogram("ttfa_cache_hit_ms", ttfaMs);
    this.deps.observability.emitLog({
      timestamp_ms: this.deps.nowEpochMs(),
      trace_id: context.traceId,
      region_code: context.regionCode,
      ephemeral_task_id: receipt.ephemeralTaskId,
      event_type: "stream_relisten_cache_hit",
      status_code: 200,
      effective_cache_domain: receipt.cacheDomain,
      latency_ms: ttfaMs,
    });

    return this.buildStaticSseResponse(replayEvents);
  }

  private buildStaticSseResponse(events: readonly StreamEventUnion[]): Response {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const ev of events) {
          const encoded = encodeSseFrame(ev);
          if (encoded.ok) {
            controller.enqueue(encoded.value);
          }
        }
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache",
      },
    });
  }

  private async resolveGatewayForSession(
    context: VerifiedGatewayContext,
    targetLang: TargetLanguageCode,
  ): Promise<HedgedTtsGateway> {
    if (this.deps.resolveSessionTtsGateway) {
      return this.deps.resolveSessionTtsGateway({
        regionCode: context.regionCode,
        subscriptionTier: context.principal.subscriptionTier,
        targetLang,
      });
    }
    return this.deps.hedgedTtsGateway;
  }

  private async startNewSynthesizedStream(
    context: VerifiedGatewayContext,
    request: OrchestrateRequest,
    effectiveCacheDomain: CacheDomain,
    effectiveOriginUrl: string,
  ): Promise<Result<Response, BffError>> {
    if (this.deps.orchestrator.streamPlanAndVerify) {
      return this.startFastTrackSynthesizedStream(
        this.deps.orchestrator.streamPlanAndVerify.bind(this.deps.orchestrator),
        context,
        request,
        effectiveCacheDomain,
        effectiveOriginUrl,
      );
    }

    const requestStartMs = this.deps.nowEpochMs();
    const ephemeralTaskId = `tsk_${randomHex(12)}`;

    // ZDR identity decoupling: NEVER pass userId or deviceId to orchestrator
    let plan: OrchestratorSessionPlan;
    try {
      plan = await this.deps.orchestrator.planAndVerify({
        ephemeralTaskId,
        regionCode: context.regionCode,
        request,
      });
    } catch {
      return {
        ok: false,
        error: this.buildOrchestratorUnavailableError(
          context,
          ephemeralTaskId,
          effectiveCacheDomain,
        ),
      };
    }

    if (plan.abortedReason) {
      return {
        ok: false,
        error: this.buildComplianceAbortError(
          context,
          ephemeralTaskId,
          plan,
          effectiveCacheDomain,
          plan.abortedReason,
        ),
      };
    }

    const plannedItems = buildVoiceAssignedPlan(
      request,
      plan,
      this.deps.runtimeParams,
      this.deps.observability,
    );

    const sessionDerivedKeyBytes =
      effectiveCacheDomain === "PRIVATE"
        ? await derivePrivateSessionKeyBytes(context.regionCode, ephemeralTaskId)
        : new Uint8Array(0);

    const sessionTtsGateway = await this.resolveGatewayForSession(
      context,
      plan.effectiveTargetLang,
    );
    let cancelled = false;
    const service = this;

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        await service.trackRun(ephemeralTaskId, () =>
          service.executeStreamLifecycle({
            controller,
            isCancelled: () => cancelled,
            context,
            request,
            effectiveCacheDomain,
            effectiveOriginUrl,
            sessionTtsGateway,
            ephemeralTaskId,
            plan,
            plannedItems,
            sessionDerivedKeyBytes,
            requestStartMs,
          }),
        );
      },
      cancel() {
        cancelled = true;
      },
    });

    return {
      ok: true,
      value: new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
        },
      }),
    };
  }

  private buildOrchestratorUnavailableError(
    context: VerifiedGatewayContext,
    ephemeralTaskId: string,
    effectiveCacheDomain: CacheDomain,
  ): BffError {
    this.deps.observability.emitLog({
      timestamp_ms: this.deps.nowEpochMs(),
      trace_id: context.traceId,
      region_code: context.regionCode,
      ephemeral_task_id: ephemeralTaskId,
      event_type: "stream_orchestrator_unavailable",
      status_code: 503,
      effective_cache_domain: effectiveCacheDomain,
      error_code: "ORCHESTRATOR_UNAVAILABLE",
    });
    return {
      status: 503,
      error_code: "ORCHESTRATOR_UNAVAILABLE",
      message: "Backend AI Orchestrator is unavailable.",
      trace_id: context.traceId,
    };
  }

  private buildComplianceAbortError(
    context: VerifiedGatewayContext,
    ephemeralTaskId: string,
    plan: OrchestratorSessionPlan,
    effectiveCacheDomain: CacheDomain,
    reason: string,
  ): BffError {
    const isDegradedUnavailable =
      reason === "ORCHESTRATOR_UNAVAILABLE" ||
      reason === "ORCHESTRATOR_FALLBACK_CROSS_LANG_UNAVAILABLE";
    const status = isDegradedUnavailable ? 503 : 403;
    this.deps.observability.emitLog({
      timestamp_ms: this.deps.nowEpochMs(),
      trace_id: context.traceId,
      region_code: context.regionCode,
      ephemeral_task_id: ephemeralTaskId,
      event_type: isDegradedUnavailable
        ? "stream_orchestrator_degraded"
        : "stream_compliance_aborted",
      status_code: status,
      detected_source_lang: plan.detectedSourceLang,
      effective_target_lang: plan.effectiveTargetLang,
      effective_cache_domain: effectiveCacheDomain,
      error_code: reason,
    });
    return {
      status,
      error_code: reason,
      message: isDegradedUnavailable
        ? "Orchestrator fallback cannot verify requested content safely."
        : "Main post blocked by regional compliance policy.",
      trace_id: context.traceId,
    };
  }

  private async startFastTrackSynthesizedStream(
    streamPlanFn: NonNullable<AnonymousOrchestratorPort["streamPlanAndVerify"]>,
    context: VerifiedGatewayContext,
    request: OrchestrateRequest,
    effectiveCacheDomain: CacheDomain,
    effectiveOriginUrl: string,
  ): Promise<Result<Response, BffError>> {
    const requestStartMs = this.deps.nowEpochMs();
    const ephemeralTaskId = `tsk_${randomHex(12)}`;
    const iterator = streamPlanFn({
      ephemeralTaskId,
      regionCode: context.regionCode,
      request,
    })[Symbol.asyncIterator]();

    let head: Awaited<ReturnType<typeof readFastTrackHead>>;
    try {
      head = await readFastTrackHead(iterator);
    } catch {
      await iterator.return?.().catch(() => undefined);
      return {
        ok: false,
        error: this.buildOrchestratorUnavailableError(
          context,
          ephemeralTaskId,
          effectiveCacheDomain,
        ),
      };
    }
    const { meta, firstAfterMeta } = head;
    if (firstAfterMeta?.kind === "post_aborted") {
      await iterator.return?.().catch(() => undefined);
      const abortedPlan = buildPlanFromSessionMeta(meta, firstAfterMeta.reason);
      return {
        ok: false,
        error: this.buildComplianceAbortError(
          context,
          ephemeralTaskId,
          abortedPlan,
          effectiveCacheDomain,
          firstAfterMeta.reason,
        ),
      };
    }

    const plan = buildPlanFromSessionMeta(meta, null);
    const sessionDerivedKeyBytes =
      effectiveCacheDomain === "PRIVATE"
        ? await derivePrivateSessionKeyBytes(context.regionCode, ephemeralTaskId)
        : new Uint8Array(0);
    const sessionTtsGateway = await this.resolveGatewayForSession(
      context,
      plan.effectiveTargetLang,
    );
    let cancelled = false;
    const service = this;

    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        await service.trackRun(ephemeralTaskId, () =>
          service.executeFastTrackLifecycle({
            controller,
            isCancelled: () => cancelled,
            iterator,
            firstAfterMeta,
            context,
            request,
            effectiveCacheDomain,
            effectiveOriginUrl,
            sessionTtsGateway,
            ephemeralTaskId,
            plan,
            sessionDerivedKeyBytes,
            requestStartMs,
          }),
        );
      },
      cancel() {
        cancelled = true;
      },
    });

    return {
      ok: true,
      value: new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache",
        },
      }),
    };
  }

  private async executeFastTrackLifecycle(params: {
    readonly controller: ReadableStreamDefaultController<Uint8Array>;
    readonly isCancelled: () => boolean;
    readonly iterator: AsyncIterator<OrchestratorStreamEventChunk>;
    readonly firstAfterMeta: OrchestratorStreamEventChunk | null;
    readonly context: VerifiedGatewayContext;
    readonly request: OrchestrateRequest;
    readonly effectiveCacheDomain: CacheDomain;
    readonly effectiveOriginUrl: string;
    readonly sessionTtsGateway: HedgedTtsGateway;
    readonly ephemeralTaskId: string;
    readonly plan: OrchestratorSessionPlan;
    readonly sessionDerivedKeyBytes: Uint8Array;
    readonly requestStartMs: number;
  }): Promise<void> {
    const recordedEvents: { afterUtteranceSeq: number; event: StreamEventUnion }[] = [];
    const pushEvent = createSseEventPusher(params.controller, params.isCancelled, recordedEvents);
    this.emitOpeningEvents(params, pushEvent);

    const state: UtteranceLoopState = {
      publicCacheKeys: [],
      utteranceIds: [],
      persistedSlices: [],
      billedDurationMs: 0,
      firstAudioRecorded: false,
      openChapterId: null,
      chapterIndex: 0,
      completedWithoutFallback: true,
      cloudSynthesisTerminal: false,
      handoverEvent: null,
      skipUntilUnitId: resolveStartUnitId(params.request),
      skippedItems: [],
    };

    let pendingItems: PlannedVoiceUtterance[] = [];
    try {
      const phase1 = await this.runFastTrackPhase1(params, state, pushEvent);
      pendingItems = state.cloudSynthesisTerminal ? [] : [...phase1.drainedRemainingItems];
      if (!phase1.stopped && !params.isCancelled()) {
        const phase2 = await this.runFastTrackPhase2(params, phase1, state, pushEvent);
        pendingItems = state.cloudSynthesisTerminal ? [] : phase2.pendingItems;
      }
      if (!state.cloudSynthesisTerminal) {
        pendingItems.push(...(await this.fillSkippedGap(params, state, pushEvent)));
      }
      if (state.cloudSynthesisTerminal) {
        pendingItems = [];
      }

      if (this.deps.onStreamSynthesizedPost && state.persistedSlices.length > 0) {
        this.deps.onStreamSynthesizedPost({
          accountId: params.context.principal.userId,
          postId: params.request.post_id,
          sourceDomain: params.request.source_domain,
          cacheDomain: params.effectiveCacheDomain,
          slices: state.persistedSlices,
        });
      }

      await this.persistSessionAndReceipt({
        context: params.context,
        request: params.request,
        plan: params.plan,
        effectiveCacheDomain: params.effectiveCacheDomain,
        ephemeralTaskId: params.ephemeralTaskId,
        recordedEvents,
        publicCacheKeys: state.publicCacheKeys,
        utteranceIds: state.utteranceIds,
        pendingItems,
        cloudSynthesisTerminal: state.cloudSynthesisTerminal,
        handoverEvent: state.handoverEvent,
        billedDurationMsSoFar: state.billedDurationMs,
        openChapterId: state.openChapterId,
        chapterIndex: state.chapterIndex,
        sessionDerivedKeyBytes: params.sessionDerivedKeyBytes,
        saveReceipt: state.completedWithoutFallback && !params.isCancelled(),
        requestStartMs: params.requestStartMs,
      });
    } finally {
      await params.iterator.return?.().catch(() => undefined);
      if (!params.isCancelled()) {
        params.controller.close();
      }
    }
  }

  private async drainExhaustedFastTrackItems(params: {
    readonly iterator: AsyncIterator<OrchestratorStreamEventChunk>;
    readonly request: OrchestrateRequest;
    readonly plan: OrchestratorSessionPlan;
    readonly startingSeq: number;
    readonly initialLastNetizenSlot: string | null;
  }): Promise<PlannedVoiceUtterance[]> {
    const nextStep = await params.iterator.next();
    const collected = await collectRemainingStreamDrafts(
      params.iterator,
      [],
      nextStep.done ? null : nextStep.value,
    );
    return buildVoiceAssignedPlan(
      params.request,
      { ...params.plan, utterances: collected.drafts },
      this.deps.runtimeParams,
      this.deps.observability,
      {
        startingSeq: params.startingSeq,
        initialLastNetizenSlot: params.initialLastNetizenSlot,
      },
    );
  }

  private async runFastTrackPhase1(
    params: {
      readonly isCancelled: () => boolean;
      readonly iterator: AsyncIterator<OrchestratorStreamEventChunk>;
      readonly firstAfterMeta: OrchestratorStreamEventChunk | null;
      readonly context: VerifiedGatewayContext;
      readonly request: OrchestrateRequest;
      readonly effectiveCacheDomain: CacheDomain;
      readonly effectiveOriginUrl: string;
      readonly sessionTtsGateway: HedgedTtsGateway;
      readonly ephemeralTaskId: string;
      readonly plan: OrchestratorSessionPlan;
      readonly sessionDerivedKeyBytes: Uint8Array;
      readonly requestStartMs: number;
    },
    state: UtteranceLoopState,
    pushEvent: (afterUtteranceSeq: number, event: StreamEventUnion) => boolean,
  ): Promise<{
    readonly stopped: boolean;
    readonly nextSeq: number;
    readonly lastNetizenSlot: string | null;
    readonly firstCommentChunk: OrchestratorStreamEventChunk | null;
    readonly drainedRemainingItems: readonly PlannedVoiceUtterance[];
  }> {
    let chunk: OrchestratorStreamEventChunk | null = params.firstAfterMeta;
    let nextSeq = 1;
    let lastNetizenSlot: string | null = null;
    let drainedRemainingItems: PlannedVoiceUtterance[] = [];

    while (!params.isCancelled() && chunk !== null) {
      if (chunk.kind !== "verified_draft" || !isFastTrackChapterDraft(chunk.draft)) {
        const stopped = chunk.kind === "post_aborted";
        if (stopped) {
          state.completedWithoutFallback = false;
        }
        return {
          stopped,
          nextSeq,
          lastNetizenSlot,
          firstCommentChunk: chunk,
          drainedRemainingItems,
        };
      }

      const assigned = assignSingleFastTrackItem({
        seq: nextSeq,
        draft: chunk.draft,
        postId: params.request.post_id,
        plan: params.plan,
        runtimeParams: this.deps.runtimeParams,
      });
      nextSeq += 1;
      lastNetizenSlot = assigned.nextLastNetizenSlot;

      const stepOutcome = await this.processSingleUtteranceStep(
        assigned.item,
        [],
        params,
        state,
        pushEvent,
        async () => {
          drainedRemainingItems = await this.drainExhaustedFastTrackItems({
            iterator: params.iterator,
            request: params.request,
            plan: params.plan,
            startingSeq: nextSeq,
            initialLastNetizenSlot: lastNetizenSlot,
          });
          return drainedRemainingItems;
        },
      );
      if (stepOutcome !== "CONTINUE") {
        return {
          stopped: true,
          nextSeq,
          lastNetizenSlot,
          firstCommentChunk: null,
          drainedRemainingItems,
        };
      }

      const pulled = await params.iterator.next();
      chunk = pulled.done ? null : pulled.value;
    }

    return {
      stopped: params.isCancelled(),
      nextSeq,
      lastNetizenSlot,
      firstCommentChunk: chunk,
      drainedRemainingItems,
    };
  }

  private async runFastTrackPhase2(
    params: {
      readonly isCancelled: () => boolean;
      readonly iterator: AsyncIterator<OrchestratorStreamEventChunk>;
      readonly context: VerifiedGatewayContext;
      readonly request: OrchestrateRequest;
      readonly effectiveCacheDomain: CacheDomain;
      readonly effectiveOriginUrl: string;
      readonly sessionTtsGateway: HedgedTtsGateway;
      readonly ephemeralTaskId: string;
      readonly plan: OrchestratorSessionPlan;
      readonly sessionDerivedKeyBytes: Uint8Array;
      readonly requestStartMs: number;
    },
    phase1: {
      readonly nextSeq: number;
      readonly lastNetizenSlot: string | null;
      readonly firstCommentChunk: OrchestratorStreamEventChunk | null;
    },
    state: UtteranceLoopState,
    pushEvent: (afterUtteranceSeq: number, event: StreamEventUnion) => boolean,
  ): Promise<{ readonly pendingItems: PlannedVoiceUtterance[] }> {
    const collected = await collectRemainingStreamDrafts(
      params.iterator,
      [],
      phase1.firstCommentChunk,
    );
    if (collected.postAborted) {
      state.completedWithoutFallback = false;
    }
    if (collected.drafts.length === 0) {
      return { pendingItems: [] };
    }
    const commentItems = buildVoiceAssignedPlan(
      params.request,
      { ...params.plan, utterances: collected.drafts },
      this.deps.runtimeParams,
      this.deps.observability,
      { startingSeq: phase1.nextSeq, initialLastNetizenSlot: phase1.lastNetizenSlot },
    );
    const processedCount = await this.executeUtteranceItemsWithState(
      { ...params, plannedItems: commentItems },
      state,
      pushEvent,
    );
    return { pendingItems: commentItems.slice(processedCount) };
  }

  private async executeStreamLifecycle(params: {
    readonly controller: ReadableStreamDefaultController<Uint8Array>;
    readonly isCancelled: () => boolean;
    readonly context: VerifiedGatewayContext;
    readonly request: OrchestrateRequest;
    readonly effectiveCacheDomain: CacheDomain;
    readonly effectiveOriginUrl: string;
    readonly sessionTtsGateway: HedgedTtsGateway;
    readonly ephemeralTaskId: string;
    readonly plan: OrchestratorSessionPlan;
    readonly plannedItems: readonly PlannedVoiceUtterance[];
    readonly sessionDerivedKeyBytes: Uint8Array;
    readonly requestStartMs: number;
  }): Promise<void> {
    const recordedEvents: { afterUtteranceSeq: number; event: StreamEventUnion }[] = [];
    const pushEvent = createSseEventPusher(params.controller, params.isCancelled, recordedEvents);

    this.emitOpeningEvents(params, pushEvent);
    const loopResult = await this.streamUtteranceLoop(
      { ...params, startUnitId: resolveStartUnitId(params.request) },
      pushEvent,
    );

    if (this.deps.onStreamSynthesizedPost && loopResult.persistedSlices.length > 0) {
      this.deps.onStreamSynthesizedPost({
        accountId: params.context.principal.userId,
        postId: params.request.post_id,
        sourceDomain: params.request.source_domain,
        cacheDomain: params.effectiveCacheDomain,
        slices: loopResult.persistedSlices,
      });
    }

    await this.persistSessionAndReceipt({
      context: params.context,
      request: params.request,
      plan: params.plan,
      effectiveCacheDomain: params.effectiveCacheDomain,
      ephemeralTaskId: params.ephemeralTaskId,
      recordedEvents,
      publicCacheKeys: loopResult.publicCacheKeys,
      utteranceIds: loopResult.utteranceIds,
      pendingItems: loopResult.remainingItems,
      cloudSynthesisTerminal: loopResult.cloudSynthesisTerminal,
      handoverEvent: loopResult.handoverEvent,
      billedDurationMsSoFar: loopResult.billedDurationMs,
      openChapterId: loopResult.openChapterId,
      chapterIndex: loopResult.chapterIndex,
      sessionDerivedKeyBytes: params.sessionDerivedKeyBytes,
      saveReceipt: loopResult.completedWithoutFallback && !params.isCancelled(),
      requestStartMs: params.requestStartMs,
    });

    if (!params.isCancelled()) {
      params.controller.close();
    }
  }

  private emitOpeningEvents(
    params: {
      readonly context: VerifiedGatewayContext;
      readonly request: OrchestrateRequest;
      readonly effectiveCacheDomain: CacheDomain;
      readonly ephemeralTaskId: string;
      readonly plan: OrchestratorSessionPlan;
    },
    pushEvent: (afterUtteranceSeq: number, event: StreamEventUnion) => boolean,
  ): void {
    pushEvent(0, {
      event: "session_meta",
      ephemeral_task_id: params.ephemeralTaskId,
      detected_source_lang: params.plan.detectedSourceLang,
      effective_target_lang: params.plan.effectiveTargetLang,
      need_translation: params.plan.needTranslation,
      effective_cache_domain: params.effectiveCacheDomain,
      compliance_flags: {
        ai_generated_disclosure: true,
        deep_synthesis_watermark: params.context.regionCode === "CN-Region",
      },
      override_rejected_reason: params.plan.overrideRejectedReason,
    });

    if (params.request.video_chapter.has_video) {
      pushEvent(0, {
        event: "video_chapter_directive",
        chapter_id: "ch_00",
        directive: mapVideoDirective(params.request.video_chapter.video_chapter_mode),
        fallback_notice: null,
      });
    }
  }

  private async streamUtteranceLoop(
    params: {
      readonly isCancelled: () => boolean;
      readonly context: VerifiedGatewayContext;
      readonly effectiveCacheDomain: CacheDomain;
      readonly effectiveOriginUrl: string;
      readonly sessionTtsGateway: HedgedTtsGateway;
      readonly ephemeralTaskId: string;
      readonly plan: OrchestratorSessionPlan;
      readonly plannedItems: readonly PlannedVoiceUtterance[];
      readonly sessionDerivedKeyBytes: Uint8Array;
      readonly requestStartMs: number;
      readonly initialBilledDurationMs?: number;
      readonly initialOpenChapterId?: string | null;
      readonly initialChapterIndex?: number;
      readonly startUnitId?: string | null;
    },
    pushEvent: (afterUtteranceSeq: number, event: StreamEventUnion) => boolean,
  ): Promise<{
    readonly publicCacheKeys: string[];
    readonly utteranceIds: string[];
    readonly persistedSlices: StreamPersistedUtteranceSlice[];
    readonly completedWithoutFallback: boolean;
    readonly cloudSynthesisTerminal: boolean;
    readonly handoverEvent: QuotaExhaustedHandoverEvent | null;
    readonly processedCount: number;
    /** Items not synthesized yet, in the order a resume continues with them. */
    readonly remainingItems: PlannedVoiceUtterance[];
    readonly billedDurationMs: number;
    readonly openChapterId: string | null;
    readonly chapterIndex: number;
  }> {
    const state: UtteranceLoopState = {
      publicCacheKeys: [],
      utteranceIds: [],
      persistedSlices: [],
      billedDurationMs: params.initialBilledDurationMs ?? 0,
      firstAudioRecorded: false,
      openChapterId: params.initialOpenChapterId ?? null,
      chapterIndex: params.initialChapterIndex ?? 0,
      completedWithoutFallback: true,
      cloudSynthesisTerminal: false,
      handoverEvent: null,
      skipUntilUnitId: params.startUnitId ?? null,
      skippedItems: [],
    };

    const processedCount = await this.executeUtteranceItemsWithState(params, state, pushEvent);
    const unfilled = state.cloudSynthesisTerminal
      ? []
      : await this.fillSkippedGap(params, state, pushEvent);
    return {
      remainingItems: state.cloudSynthesisTerminal
        ? []
        : [...params.plannedItems.slice(processedCount), ...unfilled],
      publicCacheKeys: state.publicCacheKeys,
      utteranceIds: state.utteranceIds,
      persistedSlices: state.persistedSlices,
      completedWithoutFallback: state.completedWithoutFallback,
      cloudSynthesisTerminal: state.cloudSynthesisTerminal,
      handoverEvent: state.handoverEvent,
      processedCount,
      billedDurationMs: state.billedDurationMs,
      openChapterId: state.openChapterId,
      chapterIndex: state.chapterIndex,
    };
  }

  /**
   * After the rest of the post, synthesizes what was passed over before the start unit, so later
   * taps on those blocks find their audio. Returns the items still not synthesized.
   */
  private async fillSkippedGap(
    params: Omit<
      Parameters<StreamOrchestrationService["executeUtteranceItemsWithState"]>[0],
      "plannedItems"
    >,
    state: UtteranceLoopState,
    pushEvent: (afterUtteranceSeq: number, event: StreamEventUnion) => boolean,
  ): Promise<PlannedVoiceUtterance[]> {
    const skipped = state.skippedItems;
    state.skippedItems = [];
    if (skipped.length === 0) {
      return [];
    }
    if (params.isCancelled() || !state.completedWithoutFallback) {
      return skipped;
    }
    const processedCount = await this.executeUtteranceItemsWithState(
      { ...params, plannedItems: skipped },
      state,
      pushEvent,
    );
    const unfilled = skipped.slice(processedCount);
    if (unfilled.length > 0) {
      // Part of the post was never synthesized: not a complete relisten receipt.
      state.completedWithoutFallback = false;
    }
    return unfilled;
  }

  private async executeUtteranceItemsWithState(
    params: {
      readonly isCancelled: () => boolean;
      readonly context: VerifiedGatewayContext;
      readonly effectiveCacheDomain: CacheDomain;
      readonly effectiveOriginUrl: string;
      readonly sessionTtsGateway: HedgedTtsGateway;
      readonly ephemeralTaskId: string;
      readonly plan: OrchestratorSessionPlan;
      readonly plannedItems: readonly PlannedVoiceUtterance[];
      readonly sessionDerivedKeyBytes: Uint8Array;
      readonly requestStartMs: number;
    },
    state: UtteranceLoopState,
    pushEvent: (afterUtteranceSeq: number, event: StreamEventUnion) => boolean,
  ): Promise<number> {
    let processedCount = 0;
    for (let idx = 0; idx < params.plannedItems.length; idx++) {
      const item = params.plannedItems[idx];
      if (!item || params.isCancelled()) {
        break;
      }
      const stepOutcome = await this.processSingleUtteranceStep(
        item,
        params.plannedItems.slice(idx + 1),
        params,
        state,
        pushEvent,
      );
      if (stepOutcome === "CANCELLED") {
        break;
      }
      processedCount = idx + 1;
      if (stepOutcome === "STOP_DONE") {
        break;
      }
    }
    return processedCount;
  }

  private async processSingleUtteranceStep(
    item: PlannedVoiceUtterance,
    remainingPlanned: readonly PlannedVoiceUtterance[],
    params: {
      readonly isCancelled: () => boolean;
      readonly context: VerifiedGatewayContext;
      readonly effectiveCacheDomain: CacheDomain;
      readonly effectiveOriginUrl: string;
      readonly sessionTtsGateway: HedgedTtsGateway;
      readonly ephemeralTaskId: string;
      readonly plan: OrchestratorSessionPlan;
      readonly sessionDerivedKeyBytes: Uint8Array;
      readonly requestStartMs: number;
    },
    state: UtteranceLoopState,
    pushEvent: (afterUtteranceSeq: number, event: StreamEventUnion) => boolean,
    resolveRemainingOnExhausted?: () => Promise<readonly PlannedVoiceUtterance[]>,
  ): Promise<"CONTINUE" | "CANCELLED" | "STOP_DONE"> {
    if (skipsBeforeStartUnit(item, state)) {
      return params.isCancelled() ? "CANCELLED" : "CONTINUE";
    }
    const synthResult = await this.obtainOrSynthesizeSlice({
      item,
      effectiveCacheDomain: params.effectiveCacheDomain,
      effectiveOriginUrl: params.effectiveOriginUrl,
      sessionTtsGateway: params.sessionTtsGateway,
      ephemeralTaskId: params.ephemeralTaskId,
      targetLang: params.plan.effectiveTargetLang,
      regionCode: params.context.regionCode,
      ownerScopeHash: params.context.principal.accountScopeHash,
      sessionDerivedKeyBytes: params.sessionDerivedKeyBytes,
    });

    if (params.isCancelled()) {
      return "CANCELLED";
    }

    if (!synthResult.ok) {
      state.completedWithoutFallback = false;
      pushEvent(item.utteranceSeq, {
        event: "chapter_open",
        chapter_id: `ch_fallback_${state.chapterIndex}`,
        chapter_index: state.chapterIndex,
        title: "SERVER_TTS_UNAVAILABLE_FALLBACK",
        earcon_cue: "OFFLINE_FALLBACK",
      });
      return "STOP_DONE";
    }

    const chapterPushed = this.emitChapterOpenIfChanged(item, state, pushEvent);
    if (!chapterPushed) {
      return "CANCELLED";
    }

    const uttEvent = buildUtteranceReadyEvent(
      item,
      synthResult.value.streamUrl,
      synthResult.value.chunk,
    );
    if (!pushEvent(item.utteranceSeq, uttEvent)) {
      return "CANCELLED";
    }

    if (synthResult.value.publicCacheKey) {
      state.publicCacheKeys.push(synthResult.value.publicCacheKey);
    }
    state.utteranceIds.push(item.utteranceId);
    state.persistedSlices.push({
      line_seq: item.utteranceSeq,
      utterance_id: item.utteranceId,
      utterance_kind: item.utteranceKind,
      voice_slot: item.voiceSlot,
      emotion: item.emotion,
      pause_before_ms: item.pauseBeforeMs,
      display_text: item.synthesizedText,
      chapter_title: item.chapterTitle,
      voice_used: synthResult.value.voiceUsed,
      provider_used: synthResult.value.providerUsed,
      mime_type: sniffAudioMimeType(synthResult.value.chunk.audioBytes),
      duration_ms: synthResult.value.chunk.durationMs,
      audio_bytes: synthResult.value.chunk.audioBytes,
      cache_hit: synthResult.value.cacheHit,
    });

    if (!state.firstAudioRecorded) {
      state.firstAudioRecorded = true;
      this.recordFirstAudioMetric(
        synthResult.value.cacheHit,
        params.plan.needTranslation,
        params.requestStartMs,
      );
    }

    const handover = await this.deductAndEmitCheckpoint({
      userId: params.context.principal.userId,
      item,
      chunkDurationMs: synthResult.value.chunk.durationMs,
      billedSoFarMs: state.billedDurationMs,
      remainingPlanned: [...remainingPlanned, ...state.skippedItems],
      pushEvent,
      ...(resolveRemainingOnExhausted ? { resolveRemainingOnExhausted } : {}),
    });
    state.billedDurationMs += synthResult.value.chunk.durationMs;
    if (handover) {
      state.completedWithoutFallback = false;
      state.cloudSynthesisTerminal = true;
      state.handoverEvent = handover;
      state.skippedItems = [];
      return "STOP_DONE";
    }
    return "CONTINUE";
  }

  private emitChapterOpenIfChanged(
    item: PlannedVoiceUtterance,
    state: { openChapterId: string | null; chapterIndex: number },
    pushEvent: (afterUtteranceSeq: number, event: StreamEventUnion) => boolean,
  ): boolean {
    if (state.openChapterId === item.chapterId) {
      return true;
    }
    const chapterEvent: ChapterOpenEvent = {
      event: "chapter_open",
      chapter_id: item.chapterId,
      chapter_index: state.chapterIndex,
      title: item.chapterTitle.slice(0, 120),
      earcon_cue: state.chapterIndex === 0 ? "MAIN_POST_OPEN" : "TOPIC_SWITCH",
    };
    if (!pushEvent(item.utteranceSeq, chapterEvent)) {
      return false;
    }
    state.openChapterId = item.chapterId;
    state.chapterIndex += 1;
    return true;
  }

  private async deductAndEmitCheckpoint(params: {
    readonly userId: string;
    readonly item: PlannedVoiceUtterance;
    readonly chunkDurationMs: number;
    readonly billedSoFarMs: number;
    readonly remainingPlanned: readonly PlannedVoiceUtterance[];
    readonly pushEvent: (afterUtteranceSeq: number, event: StreamEventUnion) => boolean;
    readonly resolveRemainingOnExhausted?: () => Promise<readonly PlannedVoiceUtterance[]>;
  }): Promise<QuotaExhaustedHandoverEvent | null> {
    const deduction = await this.deps.quotaLedger.deductSynthesizedDurationMs(
      params.userId,
      params.chunkDurationMs,
    );
    params.pushEvent(params.item.utteranceSeq, {
      event: "metering_checkpoint",
      billed_standard_duration_ms: params.billedSoFarMs + params.chunkDurationMs,
      remaining_quota_ms: deduction.remainingQuotaMs,
    });

    if (deduction.remainingQuotaMs > 0) {
      return null;
    }

    const resolvedRemaining = params.resolveRemainingOnExhausted
      ? await params.resolveRemainingOnExhausted()
      : params.remainingPlanned;
    const remainingItems = mapPlannedToHandoverCandidates(resolvedRemaining);
    const handover = buildQuotaExhaustedHandoverEvent(params.item.utteranceSeq, remainingItems);
    params.pushEvent(params.item.utteranceSeq, handover);
    return handover;
  }

  private async obtainOrSynthesizeSlice(params: {
    readonly item: PlannedVoiceUtterance;
    readonly effectiveCacheDomain: CacheDomain;
    readonly effectiveOriginUrl: string;
    readonly sessionTtsGateway: HedgedTtsGateway;
    readonly ephemeralTaskId: string;
    readonly targetLang: TargetLanguageCode;
    readonly regionCode: RegionCode;
    readonly ownerScopeHash: string;
    readonly sessionDerivedKeyBytes: Uint8Array;
  }): Promise<
    Result<
      {
        readonly chunk: TtsSynthesisChunk;
        readonly streamUrl: string;
        readonly publicCacheKey: string | null;
        readonly cacheHit: boolean;
        readonly voiceUsed: string;
        readonly providerUsed: string;
      },
      "SERVER_TTS_UNAVAILABLE_FALLBACK"
    >
  > {
    const cleanTtsText = sanitizeTtsInputText(
      params.item.synthesizedText,
      params.item.utteranceKind === "HOST_TRANSITION" ? 300 : 1200,
      this.deps.runtimeParams.synthesis.t_sil_max_ms,
    );

    if (params.effectiveCacheDomain === "PUBLIC") {
      return this.obtainOrSynthesizePublicSlice(params.item, cleanTtsText, params);
    }

    const ttsOutcome = await params.sessionTtsGateway.synthesize({
      ephemeralTaskId: params.ephemeralTaskId,
      text: cleanTtsText,
      targetLang: params.targetLang,
      voiceSlot: params.item.voiceSlot,
      emotion: params.item.emotion,
    });
    if (!ttsOutcome.ok) {
      return ttsOutcome;
    }

    const stored = await this.deps.audioCache.putPrivateEphemeralSlice({
      ephemeralTaskId: params.ephemeralTaskId,
      utteranceId: params.item.utteranceId,
      ownerScopeHash: params.ownerScopeHash,
      sessionDerivedKeyBytes: params.sessionDerivedKeyBytes,
      chunk: ttsOutcome.value.chunk,
      ttlSec: this.deps.runtimeParams.synthesis.t_priv_ttl_min * 60,
      nowEpochMs: this.deps.nowEpochMs(),
    });

    return {
      ok: true,
      value: {
        chunk: ttsOutcome.value.chunk,
        streamUrl: `${params.effectiveOriginUrl}${stored.streamUrlPath}`,
        publicCacheKey: null,
        cacheHit: false,
        voiceUsed: ttsOutcome.value.voiceUsed,
        providerUsed: ttsOutcome.value.providerUsed,
      },
    };
  }

  private async obtainOrSynthesizePublicSlice(
    item: PlannedVoiceUtterance,
    cleanTtsText: string,
    params: {
      readonly effectiveOriginUrl: string;
      readonly sessionTtsGateway: HedgedTtsGateway;
      readonly ephemeralTaskId: string;
      readonly targetLang: TargetLanguageCode;
      readonly regionCode: RegionCode;
    },
  ): Promise<
    Result<
      {
        readonly chunk: TtsSynthesisChunk;
        readonly streamUrl: string;
        readonly publicCacheKey: string;
        readonly cacheHit: boolean;
        readonly voiceUsed: string;
        readonly providerUsed: string;
      },
      "SERVER_TTS_UNAVAILABLE_FALLBACK"
    >
  > {
    const watermarkProfile = resolveRegionWatermarkProfile(params.regionCode);
    const targetVoice = await params.sessionTtsGateway.resolveTargetVoiceIdentity({
      targetLang: params.targetLang,
      voiceSlot: item.voiceSlot,
    });
    const cacheKey = computePublicAudioCacheKey({
      ttsCleanText: cleanTtsText,
      targetLang: params.targetLang,
      providerId: targetVoice.providerId,
      providerVoiceId: targetVoice.resolvedVoiceId,
      emotion: item.emotion,
      regionWatermarkProfile: watermarkProfile,
    });

    this.deps.observability.incrementCounter("public_cache_requests_total");
    const originMeta = {
      voiceUsed: targetVoice.resolvedVoiceId,
      providerUsed: targetVoice.providerId,
    };
    try {
      const resolved = await this.deps.audioCache.getOrSynthesizePublicSlice(
        cacheKey,
        async () => {
          const ttsOutcome = await params.sessionTtsGateway.synthesize({
            ephemeralTaskId: params.ephemeralTaskId,
            text: cleanTtsText,
            targetLang: params.targetLang,
            voiceSlot: item.voiceSlot,
            emotion: item.emotion,
          });
          if (!ttsOutcome.ok) {
            throw new Error(ttsOutcome.error);
          }
          originMeta.voiceUsed = ttsOutcome.value.voiceUsed;
          originMeta.providerUsed = ttsOutcome.value.providerUsed;
          return ttsOutcome.value.chunk;
        },
        originMeta,
      );

      if (resolved.cacheHit) {
        this.deps.observability.incrementCounter("public_cache_hits_total");
      } else {
        const archiveTask = this.deps.audioCache.enqueuePublicArchiveSlowTrack({
          cacheKey,
          chunk: resolved.chunk,
          targetLoudnessLufs: this.deps.runtimeParams.synthesis.target_loudness_lufs,
          maxTruePeakDbtp: this.deps.runtimeParams.synthesis.max_true_peak_dbtp,
        });
        this.deps.trackBackgroundTask(archiveTask);
      }

      const persistedMeta = this.deps.audioCache.getPublicSliceMeta?.(cacheKey);
      const voiceUsed = resolved.cacheHit
        ? (persistedMeta?.voiceUsed ?? targetVoice.resolvedVoiceId)
        : originMeta.voiceUsed;
      const providerUsed = resolved.cacheHit
        ? (persistedMeta?.providerUsed ?? targetVoice.providerId)
        : originMeta.providerUsed;

      return {
        ok: true,
        value: {
          chunk: resolved.chunk,
          streamUrl: `${params.effectiveOriginUrl}/v2/streams/audio/public/${cacheKey}`,
          publicCacheKey: cacheKey,
          cacheHit: resolved.cacheHit,
          voiceUsed,
          providerUsed,
        },
      };
    } catch {
      return { ok: false, error: "SERVER_TTS_UNAVAILABLE_FALLBACK" };
    }
  }

  private recordFirstAudioMetric(
    cacheHit: boolean,
    needTranslation: boolean,
    requestStartMs: number,
  ): void {
    const elapsedMs = Math.max(1, this.deps.nowEpochMs() - requestStartMs);
    if (cacheHit) {
      this.deps.observability.recordHistogram("ttfa_cache_hit_ms", elapsedMs);
      return;
    }
    this.deps.observability.recordHistogram(
      needTranslation ? "ttfa_cross_lang_cold_ms" : "ttfa_same_lang_cold_ms",
      elapsedMs,
    );
  }

  private async persistSessionAndReceipt(params: {
    readonly context: VerifiedGatewayContext;
    readonly request: OrchestrateRequest;
    readonly plan: OrchestratorSessionPlan;
    readonly effectiveCacheDomain: CacheDomain;
    readonly ephemeralTaskId: string;
    readonly recordedEvents: readonly { afterUtteranceSeq: number; event: StreamEventUnion }[];
    readonly publicCacheKeys: readonly string[];
    readonly utteranceIds: readonly string[];
    readonly pendingItems: readonly PlannedVoiceUtterance[];
    readonly cloudSynthesisTerminal: boolean;
    readonly handoverEvent: QuotaExhaustedHandoverEvent | null;
    readonly billedDurationMsSoFar: number;
    readonly openChapterId: string | null;
    readonly chapterIndex: number;
    readonly sessionDerivedKeyBytes: Uint8Array;
    readonly saveReceipt: boolean;
    readonly requestStartMs: number;
  }): Promise<void> {
    const nowMs = this.deps.nowEpochMs();
    const ttlMs = this.deps.runtimeParams.synthesis.t_priv_ttl_min * 60_000;

    const resumeRecord: ResumeSessionRecord = {
      ephemeralTaskId: params.ephemeralTaskId,
      ownerScopeHash: params.context.principal.accountScopeHash,
      regionCode: params.context.regionCode,
      cacheDomain: params.effectiveCacheDomain,
      expiresAtEpochMs: nowMs + ttlMs,
      sessionEvents: params.recordedEvents,
      completed: params.saveReceipt && !params.cloudSynthesisTerminal,
      cloud_synthesis_terminal: params.cloudSynthesisTerminal,
      handover_event: params.handoverEvent,
      effectiveTargetLang: params.plan.effectiveTargetLang,
      needTranslation: params.plan.needTranslation,
      openChapterId: params.openChapterId,
      chapterIndex: params.chapterIndex,
      billedDurationMsSoFar: params.billedDurationMsSoFar,
      pendingItems: params.cloudSynthesisTerminal ? [] : params.pendingItems,
      sessionDerivedKeyBytes: params.sessionDerivedKeyBytes,
    };
    await this.deps.resumeSessions.saveSession(resumeRecord);

    if (params.saveReceipt && !params.cloudSynthesisTerminal && params.utteranceIds.length > 0) {
      const receiptKey = computeBillingReceiptKeyHex({
        userId: params.context.principal.userId,
        orchestrateRequest: params.request,
        effectiveTargetLang: params.plan.effectiveTargetLang,
      });
      await this.deps.quotaLedger.saveBillingReceipt({
        billingReceiptKey: receiptKey,
        userId: params.context.principal.userId,
        cacheDomain: params.effectiveCacheDomain,
        ephemeralTaskId: params.ephemeralTaskId,
        publicCacheKeys: params.publicCacheKeys,
        utteranceIds: params.utteranceIds,
        cachedEvents: canonicalizeCachedEventsInPlanOrder(
          params.recordedEvents.map((e) => e.event),
        ),
        createdAtEpochMs: nowMs,
      });
    }

    this.deps.observability.emitLog({
      timestamp_ms: nowMs,
      trace_id: params.context.traceId,
      region_code: params.context.regionCode,
      ephemeral_task_id: params.ephemeralTaskId,
      event_type: "stream_completed",
      status_code: 200,
      detected_source_lang: params.plan.detectedSourceLang,
      effective_target_lang: params.plan.effectiveTargetLang,
      effective_cache_domain: params.effectiveCacheDomain,
      latency_ms: Math.max(1, nowMs - params.requestStartMs),
    });
  }
}
