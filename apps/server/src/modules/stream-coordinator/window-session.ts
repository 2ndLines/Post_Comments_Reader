import type { RuntimeConfig, VoicesConfig } from "@pcr/config-schema";
import {
  type CacheDomain,
  type ChapterOpenEvent,
  type EmotionTag,
  type HandoverUnit,
  type MeteringCheckpointEvent,
  type MeteringStage,
  type OverrideRejectedReason,
  type QuotaExhaustedHandoverEvent,
  type RegionCode,
  type ResumeCursor,
  type SessionMetaEvent,
  type StreamEvent,
  StreamEventSchema,
  type TargetLanguageCode,
  type UtteranceKind,
  type UtteranceReadyEvent,
  type WindowPausedEvent,
} from "@pcr/contracts";
import {
  type CacheIndexRecord,
  PrivateCacheForbiddenError,
  type ServerDatabasePort,
  type StreamSessionRecord,
} from "../../platform/db/uow.ts";
import type { DualDomainCacheRepository } from "../../platform/storage/dual-domain-object-store.ts";
import type { QuotaService } from "../quota/ledger-service.ts";
import {
  buildAudioSliceCacheKey,
  resolvePrimaryVoiceBinding,
} from "../tts-substrate/hedged-gateway.ts";
import { prepareTtsSynthesisInput } from "../tts-substrate/sanitizer.ts";
import { buildRegionWatermarkProfile } from "../tts-substrate/watermark.ts";

export class RevisionConflictError extends Error {
  readonly statusCode = 409;
  readonly errorCode = "REVISION_CONFLICT" as const;

  constructor(message = "Stale controllerEpoch or demandRevision rejected by CAS") {
    super(message);
    this.name = "RevisionConflictError";
  }
}

export class QuotaExhaustedPrecheckError extends Error {
  readonly statusCode = 402;
  readonly errorCode = "QUOTA_EXHAUSTED" as const;

  constructor(message = "Account millicredit pool exhausted before stream start") {
    super(message);
    this.name = "QuotaExhaustedPrecheckError";
  }
}

export interface PlannedStreamUtterance {
  readonly utteranceSeq: number;
  readonly utteranceId: string;
  readonly chapterId: string;
  readonly chapterTitle: string;
  readonly utteranceKind: UtteranceKind;
  readonly unitId: string;
  readonly authorId: string;
  readonly voiceSlot: string;
  readonly emotion: EmotionTag;
  readonly pauseBeforeMs: number;
  readonly displayText: string;
  readonly ttsText: string;
  readonly textSha256: string;
}

export interface UtteranceSynthesizeInput {
  readonly ephemeralTaskId: string;
  readonly unitId: string;
  readonly utteranceId: string;
  readonly sanitizedText: string;
  readonly billedChars: number;
  readonly serverTextSha256: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly resolvedVoiceId: string;
  readonly gainDb: number;
  readonly peakLimitDbtp: number;
  readonly targetLang: TargetLanguageCode;
  readonly emotion: EmotionTag;
  readonly regionCode: RegionCode;
  readonly signal?: AbortSignal;
}

export interface UtteranceSynthesizeOutput {
  readonly audioBuffer: Uint8Array;
  readonly audioBytes: number;
  readonly audioDurationMs: number;
  readonly audioSha256: string;
  readonly audioCodecProfile: string;
  readonly contentType: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly resolvedVoiceId: string;
  readonly billedChars: number;
  readonly billedTokens?: number;
  readonly failoverFrom: string | null;
  readonly failoverFromModelId: string | null;
}

export interface UtteranceSynthesizerPort {
  synthesize(input: UtteranceSynthesizeInput): Promise<UtteranceSynthesizeOutput>;
}

export type StreamSliceUrlResolver = (
  record: CacheIndexRecord,
  requesterAccountScopeHash: string | null,
) => Promise<string>;

export interface SlidingWindowStreamCoordinatorDeps {
  readonly db: ServerDatabasePort;
  readonly cacheRepo: DualDomainCacheRepository;
  readonly quotaService: QuotaService;
  readonly voicesConfig: VoicesConfig;
  readonly synthesizer: UtteranceSynthesizerPort;
  readonly regionCode: RegionCode;
  readonly windowAheadSec: number;
  readonly maxAheadUtterances: number;
  readonly resumeTtlSec: number;
  readonly defaultAudioCodecProfile?: string;
  readonly providerModelMap?: Readonly<Record<string, string>>;
  readonly resolveStreamUrl?: StreamSliceUrlResolver;
  readonly nowMs?: () => number;
}

export interface StreamPreflightRequest {
  readonly ephemeralTaskId: string;
  readonly userId: string;
  readonly accountScopeHash: string;
  readonly billingPeriodKey: string;
  readonly controllerEpoch: number;
  readonly demandRevision: number;
  readonly resumeCursor?: ResumeCursor | undefined;
  readonly isSameAccountReplay?: boolean | undefined;
  readonly isOfficialSample?: boolean | undefined;
}

export interface StreamPreflightResult {
  readonly mode: "NEW" | "RESUME" | "TERMINAL_REPLAY";
}

type SessionCasInput = Pick<
  StreamPreflightRequest,
  "ephemeralTaskId" | "accountScopeHash" | "controllerEpoch" | "demandRevision" | "resumeCursor"
>;

export interface StreamWindowRequest {
  readonly ephemeralTaskId: string;
  readonly userId: string;
  readonly accountScopeHash: string;
  readonly billingPeriodKey: string;
  readonly postId: string;
  readonly effectiveCacheDomain: CacheDomain;
  readonly detectedSourceLang: string;
  readonly effectiveTargetLang: TargetLanguageCode;
  readonly needTranslation: boolean;
  readonly overrideRejectedReason?: OverrideRejectedReason | null;
  readonly controllerEpoch: number;
  readonly demandRevision: number;
  readonly resumeCursor?: ResumeCursor | undefined;
  readonly startUnitId?: string | undefined;
  readonly isSameAccountReplay?: boolean | undefined;
  readonly isOfficialSample?: boolean | undefined;
  readonly utterances: readonly PlannedStreamUtterance[];
  readonly signal?: AbortSignal | undefined;
}

interface PersistedTerminalEnvelope {
  readonly version: 1;
  readonly handover: QuotaExhaustedHandoverEvent;
  readonly billedUtterances: readonly UtteranceReadyEvent[];
}

interface ResolvedAudioSlice {
  readonly cacheHit: boolean;
  readonly streamUrl: string;
  readonly audioDurationMs: number;
  readonly audioBytes: number;
  readonly audioSha256: string;
  readonly audioCodecProfile: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly billedChars: number;
  readonly billedTokens: number;
  readonly failoverFrom: string | null;
  readonly failoverFromModelId: string | null;
  readonly serverTextSha256: string;
}

const DEFAULT_PROVIDER_MODELS: Readonly<Record<string, string>> = {
  dashscope: "cosyvoice-v2",
  volcengine: "seed-tts-1.0",
  minimax: "speech-02-hd",
  openai: "gpt-4o-mini-tts",
  elevenlabs: "eleven_multilingual_v2",
  "google-tts": "chirp3-hd",
};

const DEFAULT_AUDIO_CODEC_PROFILE = "aac_lc_24k_mono_64k";

export function fromRuntimeConfigWindowOptions(runtime: RuntimeConfig): {
  readonly windowAheadSec: number;
  readonly maxAheadUtterances: number;
  readonly resumeTtlSec: number;
} {
  return {
    windowAheadSec: runtime.window_ahead_sec,
    maxAheadUtterances: runtime.ahead_max_utterances,
    resumeTtlSec: runtime.resume_ttl_sec,
  };
}

function validateCursorTaskId(cursor: ResumeCursor | undefined, ephemeralTaskId: string): void {
  if (
    cursor !== undefined &&
    cursor.ephemeral_task_id !== null &&
    cursor.ephemeral_task_id !== ephemeralTaskId
  ) {
    throw new RevisionConflictError(
      "resumeCursor.ephemeral_task_id does not match request ephemeralTaskId",
    );
  }
}

function validateCursorAgainstExisting(
  cursor: ResumeCursor | undefined,
  existing: StreamSessionRecord,
  req: SessionCasInput,
): void {
  if (cursor === undefined) {
    return;
  }
  if (cursor.controller_epoch > req.controllerEpoch) {
    throw new RevisionConflictError(
      "resumeCursor.controller_epoch exceeds request controllerEpoch",
    );
  }
  if (cursor.controller_epoch < existing.controllerEpoch) {
    throw new RevisionConflictError("Stale resumeCursor.controller_epoch rejected");
  }
  if (
    cursor.controller_epoch === existing.controllerEpoch &&
    cursor.demand_revision < existing.demandRevision
  ) {
    throw new RevisionConflictError("Stale resumeCursor.demand_revision rejected");
  }
}

function validateSessionCas(
  existing: StreamSessionRecord | null,
  req: SessionCasInput,
): "NEW" | "RESUME" | "TERMINAL_REPLAY" {
  validateCursorTaskId(req.resumeCursor, req.ephemeralTaskId);
  if (existing === null) {
    return "NEW";
  }
  if (existing.accountScopeHash !== req.accountScopeHash) {
    throw new PrivateCacheForbiddenError("Stream session belongs to a different account");
  }
  validateCursorAgainstExisting(req.resumeCursor, existing, req);

  if (req.controllerEpoch < existing.controllerEpoch) {
    throw new RevisionConflictError(
      `Stale controllerEpoch ${req.controllerEpoch} < committed ${existing.controllerEpoch}`,
    );
  }
  if (existing.cloudSynthesisTerminal) {
    if (
      req.controllerEpoch === existing.controllerEpoch &&
      req.demandRevision < existing.demandRevision
    ) {
      throw new RevisionConflictError("Stale demandRevision on terminal session");
    }
    return "TERMINAL_REPLAY";
  }
  if (
    req.controllerEpoch === existing.controllerEpoch &&
    req.demandRevision <= existing.demandRevision
  ) {
    throw new RevisionConflictError(
      `Non-advancing demandRevision ${req.demandRevision} <= committed ${existing.demandRevision}`,
    );
  }
  return "RESUME";
}

function resolveFailoverMetadata(
  synthOutput: UtteranceSynthesizeOutput | null,
  resolvedProviderId: string,
  primaryProviderId: string,
  primaryModelId: string,
): { readonly failoverFrom: string | null; readonly failoverFromModelId: string | null } {
  if (synthOutput !== null) {
    return {
      failoverFrom: synthOutput.failoverFrom,
      failoverFromModelId: synthOutput.failoverFromModelId,
    };
  }
  if (resolvedProviderId !== primaryProviderId) {
    return {
      failoverFrom: primaryProviderId,
      failoverFromModelId: primaryModelId,
    };
  }
  return { failoverFrom: null, failoverFromModelId: null };
}

function resolveStartIndex(
  utterances: readonly PlannedStreamUtterance[],
  req: StreamWindowRequest,
  existing: StreamSessionRecord | null,
): number {
  if (existing !== null) {
    const resumeAfterSeq = Math.max(
      existing.lastEmittedSeq,
      req.resumeCursor?.last_ack_utterance_seq ?? 0,
    );
    const nextIdx = utterances.findIndex((u) => u.utteranceSeq > resumeAfterSeq);
    return nextIdx >= 0 ? nextIdx : utterances.length;
  }
  if (req.startUnitId !== undefined) {
    const targetIdx = utterances.findIndex((u) => u.unitId === req.startUnitId);
    if (targetIdx >= 0) {
      return targetIdx;
    }
  }
  return 0;
}

function buildSessionMetaEvent(req: StreamWindowRequest, regionCode: RegionCode): SessionMetaEvent {
  return {
    event: "session_meta",
    ephemeral_task_id: req.ephemeralTaskId,
    controller_epoch: req.controllerEpoch,
    demand_revision: req.demandRevision,
    detected_source_lang: req.detectedSourceLang,
    effective_target_lang: req.effectiveTargetLang,
    need_translation: req.needTranslation,
    effective_cache_domain: req.effectiveCacheDomain,
    ai_generated_disclosure: true,
    deep_synthesis_watermark: regionCode === "CN-Region",
    override_rejected_reason: req.overrideRejectedReason ?? null,
  };
}

function buildChapterOpenEvent(
  utterance: PlannedStreamUtterance,
  chapterIndex: number,
): ChapterOpenEvent {
  return {
    event: "chapter_open",
    chapter_id: utterance.chapterId,
    chapter_index: chapterIndex,
    title: utterance.chapterTitle,
    earcon_cue: chapterIndex === 0 ? "MAIN_POST_OPEN" : "TOPIC_SWITCH",
  };
}

function buildUtteranceReadyEvent(
  utterance: PlannedStreamUtterance,
  audio: ResolvedAudioSlice,
): UtteranceReadyEvent {
  const isVerbatim = utterance.utteranceKind === "SAME_LANG_VERBATIM";
  const isTranslated = utterance.utteranceKind === "CROSS_LANG_TRANSLATED";
  const isHost = utterance.utteranceKind === "HOST_TRANSITION";

  return {
    event: "utterance_ready",
    utterance_seq: utterance.utteranceSeq,
    utterance_id: utterance.utteranceId,
    chapter_id: utterance.chapterId,
    utterance_kind: utterance.utteranceKind,
    unit_id: isHost ? null : utterance.unitId,
    text_sha256: isHost ? null : utterance.textSha256,
    server_text_sha256: audio.serverTextSha256,
    audio_sha256: audio.audioSha256,
    translated_tts_text: isVerbatim || !isTranslated ? null : utterance.ttsText,
    host_text: isHost ? utterance.displayText.slice(0, 300) : null,
    voice_slot: utterance.voiceSlot,
    emotion: utterance.emotion,
    pause_before_ms: utterance.pauseBeforeMs,
    audio_descriptor: {
      stream_url: audio.streamUrl,
      audio_duration_ms: audio.audioDurationMs,
      audio_bytes: audio.audioBytes,
      audio_sha256: audio.audioSha256,
      audio_codec_profile: audio.audioCodecProfile,
    },
  };
}

function buildHandoverUnits(remaining: readonly PlannedStreamUtterance[]): HandoverUnit[] {
  const units: HandoverUnit[] = [];
  for (const item of remaining) {
    if (
      item.utteranceKind !== "SAME_LANG_VERBATIM" &&
      item.utteranceKind !== "CROSS_LANG_TRANSLATED"
    ) {
      continue;
    }
    units.push({
      unit_id: item.unitId,
      utterance_kind: item.utteranceKind,
      text_sha256: item.textSha256,
      translated_tts_text: item.utteranceKind === "CROSS_LANG_TRANSLATED" ? item.ttsText : null,
    });
  }
  return units;
}

function buildHandoverEvent(
  remaining: readonly PlannedStreamUtterance[],
  completedSeq: number,
  controllerEpoch: number,
  demandRevision: number,
): QuotaExhaustedHandoverEvent {
  return {
    event: "quota_exhausted_handover",
    completed_utterance_seq: completedSeq,
    remaining_mc: 0,
    controller_epoch: controllerEpoch,
    demand_revision: demandRevision,
    handover_units: buildHandoverUnits(remaining),
  };
}

function buildWindowPausedEvent(params: {
  readonly ephemeralTaskId: string;
  readonly lastEmittedSeq: number;
  readonly controllerEpoch: number;
  readonly demandRevision: number;
  readonly roundDurationMs: number;
  readonly roundEmittedCount: number;
  readonly remainingCount: number;
}): WindowPausedEvent {
  return {
    event: "window_paused",
    resume_cursor: {
      ephemeral_task_id: params.ephemeralTaskId,
      last_ack_utterance_seq: params.lastEmittedSeq,
      controller_epoch: params.controllerEpoch,
      demand_revision: params.demandRevision,
    },
    controller_epoch: params.controllerEpoch,
    demand_revision: params.demandRevision,
    buffered_audio_sec: Math.floor(params.roundDurationMs / 1000),
    emitted_utterance_count: params.roundEmittedCount,
    remaining_utterance_count: params.remainingCount,
  };
}

function parseTerminalEnvelope(rawJson: string | null): PersistedTerminalEnvelope | null {
  if (!rawJson) {
    return null;
  }
  const parsed = JSON.parse(rawJson) as Partial<PersistedTerminalEnvelope>;
  if (parsed.version !== 1 || parsed.handover === undefined) {
    return null;
  }
  return {
    version: 1,
    handover: parsed.handover,
    billedUtterances: Array.isArray(parsed.billedUtterances) ? parsed.billedUtterances : [],
  };
}

function resolveMeteringStage(
  cacheHit: boolean,
  isSameAccountReplay: boolean,
  isOfficialSample: boolean,
): MeteringStage {
  if (!cacheHit) {
    return "tts";
  }
  return isSameAccountReplay || isOfficialSample ? "replay_free" : "cache_hit";
}

function createLinkedSignal(parent?: AbortSignal): {
  readonly controller: AbortController;
  readonly dispose: () => void;
} {
  const controller = new AbortController();
  if (!parent) {
    return { controller, dispose: () => undefined };
  }
  if (parent.aborted) {
    controller.abort(parent.reason);
    return { controller, dispose: () => undefined };
  }
  const onAbort = (): void => {
    controller.abort(parent.reason);
  };
  parent.addEventListener("abort", onAbort, { once: true });
  return {
    controller,
    dispose: () => parent.removeEventListener("abort", onAbort),
  };
}

function validateAndEmit(event: StreamEvent): StreamEvent {
  return StreamEventSchema.parse(event);
}

export class SlidingWindowStreamCoordinator {
  readonly #db: ServerDatabasePort;
  readonly #cacheRepo: DualDomainCacheRepository;
  readonly #quotaService: QuotaService;
  readonly #voicesConfig: VoicesConfig;
  readonly #synthesizer: UtteranceSynthesizerPort;
  readonly #regionCode: RegionCode;
  readonly #windowAheadMs: number;
  readonly #maxAheadUtterances: number;
  readonly #resumeTtlSec: number;
  readonly #defaultAudioCodecProfile: string;
  readonly #providerModelMap: Readonly<Record<string, string>>;
  readonly #resolveStreamUrl: StreamSliceUrlResolver | undefined;
  readonly #nowMs: () => number;
  readonly #activeControllers = new Map<string, AbortController>();

  constructor(deps: SlidingWindowStreamCoordinatorDeps) {
    this.#db = deps.db;
    this.#cacheRepo = deps.cacheRepo;
    this.#quotaService = deps.quotaService;
    this.#voicesConfig = deps.voicesConfig;
    this.#synthesizer = deps.synthesizer;
    this.#regionCode = deps.regionCode;
    this.#windowAheadMs = Math.max(1000, deps.windowAheadSec * 1000);
    this.#maxAheadUtterances = Math.max(1, deps.maxAheadUtterances);
    this.#resumeTtlSec = Math.max(60, deps.resumeTtlSec);
    this.#defaultAudioCodecProfile = deps.defaultAudioCodecProfile ?? DEFAULT_AUDIO_CODEC_PROFILE;
    this.#providerModelMap = { ...DEFAULT_PROVIDER_MODELS, ...(deps.providerModelMap ?? {}) };
    this.#resolveStreamUrl = deps.resolveStreamUrl;
    this.#nowMs = deps.nowMs ?? (() => Date.now());
  }

  async preflightStreamWindow(req: StreamPreflightRequest): Promise<StreamPreflightResult> {
    const mode = await this.#db.withTransaction(async (tx) => {
      const existing = await tx.findStreamSession(req.ephemeralTaskId);
      return validateSessionCas(existing, req);
    });
    if (mode === "TERMINAL_REPLAY") {
      return { mode };
    }
    const isFreeReplay = req.isSameAccountReplay === true || req.isOfficialSample === true;
    if (!isFreeReplay) {
      const precheck = await this.#quotaService.precheck(req.userId, req.billingPeriodKey);
      if (!precheck.allowed) {
        throw new QuotaExhaustedPrecheckError();
      }
    }
    return { mode };
  }

  async *streamWindow(req: StreamWindowRequest): AsyncGenerator<StreamEvent, void, void> {
    const casResult = await this.#acquireSessionCas(req);
    if (casResult.mode === "TERMINAL_REPLAY") {
      yield* this.#replayTerminalSession(req, casResult.session);
      return;
    }

    const precheck = await this.#quotaService.precheck(req.userId, req.billingPeriodKey);
    const isFreeReplay = req.isSameAccountReplay === true || req.isOfficialSample === true;
    if (!isFreeReplay && !precheck.allowed) {
      throw new QuotaExhaustedPrecheckError();
    }

    const linked = createLinkedSignal(req.signal);
    const previousController = this.#activeControllers.get(req.ephemeralTaskId);
    if (previousController !== undefined) {
      previousController.abort(new Error("SUPERSEDED_BY_NEWER_EPOCH"));
    }
    this.#activeControllers.set(req.ephemeralTaskId, linked.controller);

    try {
      yield* this.#runActiveWindow(req, casResult.previousSession, linked.controller.signal);
    } finally {
      linked.dispose();
      if (this.#activeControllers.get(req.ephemeralTaskId) === linked.controller) {
        this.#activeControllers.delete(req.ephemeralTaskId);
      }
    }
  }

  async #acquireSessionCas(req: StreamWindowRequest): Promise<{
    readonly mode: "NEW" | "RESUME" | "TERMINAL_REPLAY";
    readonly session: StreamSessionRecord;
    readonly previousSession: StreamSessionRecord | null;
  }> {
    return this.#db.withTransaction(async (tx) => {
      const existing = await tx.lockStreamSession(req.ephemeralTaskId);
      const mode = validateSessionCas(existing, req);
      const nowDate = new Date(this.#nowMs());
      const expiresAt = new Date(this.#nowMs() + this.#resumeTtlSec * 1000);

      const updated = await tx.upsertStreamSession({
        ephemeralTaskId: req.ephemeralTaskId,
        accountScopeHash: req.accountScopeHash,
        postId: req.postId,
        effectiveCacheDomain: req.effectiveCacheDomain,
        controllerEpoch: req.controllerEpoch,
        demandRevision: req.demandRevision,
        cloudSynthesisTerminal: existing?.cloudSynthesisTerminal ?? false,
        handoverPayloadJson: existing?.handoverPayloadJson ?? null,
        lastEmittedSeq: existing?.lastEmittedSeq ?? 0,
        expiresAt,
        updatedAt: nowDate,
      });
      return { mode, session: updated, previousSession: existing };
    });
  }

  *#replayTerminalSession(
    req: StreamWindowRequest,
    session: StreamSessionRecord,
  ): Generator<StreamEvent, void, void> {
    yield validateAndEmit(buildSessionMetaEvent(req, this.#regionCode));
    const envelope = parseTerminalEnvelope(session.handoverPayloadJson);
    if (envelope === null) {
      return;
    }
    const ackSeq = req.resumeCursor?.last_ack_utterance_seq ?? 0;
    for (const utt of envelope.billedUtterances) {
      if (utt.utterance_seq > ackSeq) {
        yield validateAndEmit(utt);
      }
    }
    yield validateAndEmit({
      ...envelope.handover,
      controller_epoch: req.controllerEpoch,
      demand_revision: req.demandRevision,
    });
  }

  async *#runActiveWindow(
    req: StreamWindowRequest,
    previousSession: StreamSessionRecord | null,
    signal: AbortSignal,
  ): AsyncGenerator<StreamEvent, void, void> {
    if (signal.aborted) {
      return;
    }
    yield validateAndEmit(buildSessionMetaEvent(req, this.#regionCode));

    const startIdx = resolveStartIndex(req.utterances, req, previousSession);
    const loopState = {
      emittedUtterances: [] as UtteranceReadyEvent[],
      openChapterId: null as string | null,
      chapterIndex: 0,
      roundDurationMs: 0,
      roundEmittedCount: 0,
      lastEmittedSeq: previousSession?.lastEmittedSeq ?? 0,
    };

    for (let idx = startIdx; idx < req.utterances.length; idx += 1) {
      const utterance = req.utterances[idx];
      if (utterance === undefined) {
        continue;
      }
      if (signal.aborted) {
        await this.#persistSessionProgress(req, loopState.lastEmittedSeq, false, null);
        return;
      }

      const step = await this.#processSingleUtteranceStep(
        req,
        utterance,
        req.utterances.slice(idx + 1),
        loopState,
        signal,
      );
      for (const ev of step.events) {
        yield validateAndEmit(ev);
      }
      if (step.stopRound) {
        return;
      }
    }

    await this.#persistSessionProgress(req, loopState.lastEmittedSeq, false, null);
  }

  async #tryFetchUtterance(
    req: StreamWindowRequest,
    utterance: PlannedStreamUtterance,
    signal: AbortSignal,
  ): Promise<ResolvedAudioSlice | null> {
    try {
      const audio = await this.#fetchOrSynthesizeUtterance(req, utterance, signal);
      return signal.aborted ? null : audio;
    } catch (err) {
      if (signal.aborted) {
        return null;
      }
      throw err;
    }
  }

  async #processSingleUtteranceStep(
    req: StreamWindowRequest,
    utterance: PlannedStreamUtterance,
    remainingUtterances: readonly PlannedStreamUtterance[],
    loopState: {
      emittedUtterances: UtteranceReadyEvent[];
      openChapterId: string | null;
      chapterIndex: number;
      roundDurationMs: number;
      roundEmittedCount: number;
      lastEmittedSeq: number;
    },
    signal: AbortSignal,
  ): Promise<{ readonly events: readonly StreamEvent[]; readonly stopRound: boolean }> {
    const events: StreamEvent[] = [];
    if (utterance.chapterId !== loopState.openChapterId) {
      events.push(buildChapterOpenEvent(utterance, loopState.chapterIndex));
      loopState.openChapterId = utterance.chapterId;
      loopState.chapterIndex += 1;
    }

    const audio = await this.#tryFetchUtterance(req, utterance, signal);
    if (audio === null) {
      await this.#persistSessionProgress(req, loopState.lastEmittedSeq, false, null);
      return { events: [], stopRound: true };
    }

    const settled = await this.#settleUtteranceBilling(req, utterance, audio);
    const readyEvent = buildUtteranceReadyEvent(utterance, audio);
    loopState.emittedUtterances.push(readyEvent);
    loopState.lastEmittedSeq = utterance.utteranceSeq;
    loopState.roundDurationMs += audio.audioDurationMs;
    loopState.roundEmittedCount += 1;

    events.push(readyEvent, settled.checkpoint);

    if (settled.quotaExhausted) {
      const handover = buildHandoverEvent(
        remainingUtterances,
        loopState.lastEmittedSeq,
        req.controllerEpoch,
        req.demandRevision,
      );
      const envelope: PersistedTerminalEnvelope = {
        version: 1,
        handover,
        billedUtterances: loopState.emittedUtterances,
      };
      await this.#persistSessionProgress(
        req,
        loopState.lastEmittedSeq,
        true,
        JSON.stringify(envelope),
      );
      events.push(handover);
      return { events, stopRound: true };
    }

    const hitWindowLimit =
      loopState.roundDurationMs >= this.#windowAheadMs ||
      loopState.roundEmittedCount >= this.#maxAheadUtterances;
    if (hitWindowLimit && remainingUtterances.length > 0) {
      await this.#persistSessionProgress(req, loopState.lastEmittedSeq, false, null);
      events.push(
        buildWindowPausedEvent({
          ephemeralTaskId: req.ephemeralTaskId,
          lastEmittedSeq: loopState.lastEmittedSeq,
          controllerEpoch: req.controllerEpoch,
          demandRevision: req.demandRevision,
          roundDurationMs: loopState.roundDurationMs,
          roundEmittedCount: loopState.roundEmittedCount,
          remainingCount: remainingUtterances.length,
        }),
      );
      return { events, stopRound: true };
    }

    return { events, stopRound: false };
  }

  async #settleUtteranceBilling(
    req: StreamWindowRequest,
    utterance: PlannedStreamUtterance,
    audio: ResolvedAudioSlice,
  ): Promise<{
    readonly checkpoint: MeteringCheckpointEvent;
    readonly quotaExhausted: boolean;
  }> {
    const stage = resolveMeteringStage(
      audio.cacheHit,
      req.isSameAccountReplay === true,
      req.isOfficialSample === true,
    );
    const settled = await this.#quotaService.settleCall({
      idempotencyKey: `${req.ephemeralTaskId}:tts:${utterance.utteranceSeq}`,
      ephemeralTaskId: req.ephemeralTaskId,
      userId: req.userId,
      billingPeriodKey: req.billingPeriodKey,
      callerSource: "client_stream_tts",
      regionCode: this.#regionCode,
      stage,
      seq: utterance.utteranceSeq,
      channel: "tts",
      cacheDomain: req.effectiveCacheDomain,
      ...(req.isSameAccountReplay !== undefined
        ? { isSameAccountReplay: req.isSameAccountReplay }
        : {}),
      ...(req.isOfficialSample !== undefined ? { isOfficialSample: req.isOfficialSample } : {}),
      providerId: audio.providerId,
      modelId: audio.modelId,
      failoverFrom: audio.failoverFrom,
      failoverFromModelId: audio.failoverFromModelId,
      metrics: {
        billedChars: audio.billedChars,
        billedTokens: audio.billedTokens,
        audioDurationMs: audio.audioDurationMs,
      },
    });
    const isExemptFree =
      settled.deltaMc === 0 &&
      (req.isOfficialSample === true ||
        stage === "replay_free" ||
        (req.isSameAccountReplay === true && stage === "cache_hit"));
    return {
      checkpoint: {
        event: "metering_checkpoint",
        remaining_mc: Math.max(0, settled.remainingMc),
        delta_mc: settled.deltaMc,
        billed_duration_ms: audio.audioDurationMs,
        stage,
      },
      quotaExhausted: isExemptFree ? false : settled.quotaExhausted,
    };
  }

  async #fetchOrSynthesizeUtterance(
    req: StreamWindowRequest,
    utterance: PlannedStreamUtterance,
    signal: AbortSignal,
  ): Promise<ResolvedAudioSlice> {
    const binding = resolvePrimaryVoiceBinding(
      this.#voicesConfig,
      utterance.voiceSlot,
      req.effectiveTargetLang,
    );
    const defaultModelId = this.#providerModelMap[binding.providerId] ?? binding.providerId;
    const prepared = prepareTtsSynthesisInput({
      unitId: utterance.unitId,
      authorId: utterance.authorId,
      displayText: utterance.displayText,
      rawTtsText: utterance.ttsText,
    });
    const cacheKey = buildAudioSliceCacheKey({
      serverTextSha256: prepared.serverTextSha256,
      targetLang: req.effectiveTargetLang,
      providerId: binding.providerId,
      resolvedVoiceId: binding.resolvedVoiceId,
      emotion: utterance.emotion,
      regionWatermarkProfile: buildRegionWatermarkProfile(this.#regionCode),
      audioCodecProfile: this.#defaultAudioCodecProfile,
    });

    let synthOutput: UtteranceSynthesizeOutput | null = null;
    const cacheResult = await this.#cacheRepo.getOrCompute(
      {
        cacheKey,
        cacheDomain: req.effectiveCacheDomain,
        artifactKind: "AUDIO_SLICE",
        requesterAccountScopeHash:
          req.effectiveCacheDomain === "PRIVATE" ? req.accountScopeHash : null,
      },
      async () => {
        const created = await this.#synthesizer.synthesize({
          ephemeralTaskId: req.ephemeralTaskId,
          unitId: utterance.unitId,
          utteranceId: utterance.utteranceId,
          sanitizedText: prepared.sanitizedTtsText,
          billedChars: prepared.billedChars,
          serverTextSha256: prepared.serverTextSha256,
          providerId: binding.providerId,
          modelId: defaultModelId,
          resolvedVoiceId: binding.resolvedVoiceId,
          gainDb: binding.gainDb,
          peakLimitDbtp: binding.peakLimitDbtp,
          targetLang: req.effectiveTargetLang,
          emotion: utterance.emotion,
          regionCode: this.#regionCode,
          signal,
        });
        synthOutput = created;
        return {
          providerId: created.providerId,
          resolvedVoiceId: created.resolvedVoiceId,
          audioDurationMs: created.audioDurationMs,
          serverTextSha256: prepared.serverTextSha256,
          audioSha256: created.audioSha256,
          contentType: created.contentType,
          payload: created.audioBuffer,
        };
      },
    );

    const requesterScopeHash = req.effectiveCacheDomain === "PRIVATE" ? req.accountScopeHash : null;
    const streamUrl =
      this.#resolveStreamUrl !== undefined
        ? await this.#resolveStreamUrl(cacheResult.record, requesterScopeHash)
        : await this.#cacheRepo.getPresignedObjectUrl(cacheResult.record, requesterScopeHash);
    const resolvedProviderId = cacheResult.record.providerId;
    const resolvedModelId =
      synthOutput !== null
        ? (synthOutput as UtteranceSynthesizeOutput).modelId
        : (this.#providerModelMap[resolvedProviderId] ?? defaultModelId);
    const failoverMeta = resolveFailoverMetadata(
      synthOutput,
      resolvedProviderId,
      binding.providerId,
      defaultModelId,
    );

    return {
      cacheHit: cacheResult.hit,
      streamUrl,
      audioDurationMs: Math.max(1, cacheResult.record.audioDurationMs),
      audioBytes: Math.max(1, cacheResult.record.audioBytes || cacheResult.payload.byteLength),
      audioSha256: cacheResult.record.audioSha256 ?? prepared.serverTextSha256,
      audioCodecProfile:
        synthOutput !== null
          ? (synthOutput as UtteranceSynthesizeOutput).audioCodecProfile
          : this.#defaultAudioCodecProfile,
      providerId: resolvedProviderId,
      modelId: resolvedModelId,
      billedChars: prepared.billedChars,
      billedTokens:
        synthOutput !== null ? ((synthOutput as UtteranceSynthesizeOutput).billedTokens ?? 0) : 0,
      failoverFrom: failoverMeta.failoverFrom,
      failoverFromModelId: failoverMeta.failoverFromModelId,
      serverTextSha256: cacheResult.record.serverTextSha256,
    };
  }

  async #persistSessionProgress(
    req: StreamWindowRequest,
    lastEmittedSeq: number,
    cloudSynthesisTerminal: boolean,
    handoverPayloadJson: string | null,
  ): Promise<boolean> {
    const nowDate = new Date(this.#nowMs());
    const expiresAt = new Date(this.#nowMs() + this.#resumeTtlSec * 1000);
    return this.#db.withTransaction(async (tx) => {
      const existing = await tx.lockStreamSession(req.ephemeralTaskId);
      const stillOwned =
        existing === null ||
        (existing.controllerEpoch === req.controllerEpoch &&
          existing.demandRevision === req.demandRevision &&
          !existing.cloudSynthesisTerminal);
      if (!stillOwned) {
        return false;
      }
      await tx.upsertStreamSession({
        ephemeralTaskId: req.ephemeralTaskId,
        accountScopeHash: req.accountScopeHash,
        postId: req.postId,
        effectiveCacheDomain: req.effectiveCacheDomain,
        controllerEpoch: req.controllerEpoch,
        demandRevision: req.demandRevision,
        cloudSynthesisTerminal,
        handoverPayloadJson,
        lastEmittedSeq,
        expiresAt,
        updatedAt: nowDate,
      });
      return true;
    });
  }
}
