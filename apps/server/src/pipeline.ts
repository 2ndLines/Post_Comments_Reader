import crypto from "node:crypto";
import { cleanCanonicalText, computeUnitHashV2 } from "@pcr/canonical-spec";
import type { VoicesConfig } from "@pcr/config-schema";
import {
  type CacheDomain,
  type RegionCode,
  type TargetLanguageCode,
  TargetLanguageCodeSchema,
} from "@pcr/contracts";
import {
  type ClusterSelectorPort,
  DeterministicRegionalModerator,
  DirectorEngine,
  type EditorialContext,
  type EditorialDependencies,
  type EditorialDirectorPrefs,
  type EditorialLanguagePrefs,
  type EditorialRuntimeParams,
  type EditorialUnit,
  type LocalPromptOverride,
  loadEditorialRuntimeParams,
  type RegionalModerationPort,
  rerankCommentUnits,
  type SemanticEquivalenceVerifierPort,
  type VerbatimTranslatorPort,
  type VerifiedScriptPlan,
  type VerifiedScriptUnit,
} from "./modules/editorial/index.ts";
import {
  LlmCircuitBreaker,
  type LlmSubstrate,
  type PipelineCallerSource,
  scrubSecrets,
} from "./modules/llm-substrate/index.ts";
import type { PlannedStreamUtterance } from "./modules/stream-coordinator/index.ts";
import {
  type AudioPostProcessOptions,
  buildAudioSliceCacheKey,
  buildRegionWatermarkProfile,
  buildWatermarkSpec,
  HedgedTtsGateway,
  type HedgedTtsResult,
  type PreparedTtsSynthesisInput,
  type ProcessedAudioSegment,
  parseWavDurationMs,
  prepareTtsSynthesisInput,
  type ResolvedVoiceBinding,
  resolveVoiceSlotCandidates,
  type TtsProviderAdapter,
  type TtsProviderCandidate,
} from "./modules/tts-substrate/index.ts";
import { loadRegionConfigSet } from "./platform/config/config-loader.ts";
import type { DualDomainCacheRepository } from "./platform/storage/dual-domain-object-store.ts";

export * from "./modules/editorial/index.ts";
export * from "./modules/llm-substrate/index.ts";

export const PIPELINE_STAGES = [
  "canonicalize",
  "rerank",
  "moderation",
  "director",
  "tts_sanitize",
  "tts_synthesize",
  "audio_postproc",
] as const;

export type PipelineStage = (typeof PIPELINE_STAGES)[number];
export type ModerationPort = RegionalModerationPort;
export type StageTraceStatus = "COMPLETED" | "BLOCKED" | "SKIPPED" | "FAILED";
export type ConvergedPipelineStatus = "COMPLETED" | "STOPPED_AT_HOOK" | "BLOCKED" | "ABORTED";

export interface StageStartMeta {
  readonly ephemeralTaskId: string;
  readonly callerSource: PipelineCallerSource;
  readonly regionCode: RegionCode;
  readonly stageIndex: number;
  readonly startedAtEpochMs: number;
  readonly inputCount: number;
}

export interface StageTraceRecord {
  readonly stage: PipelineStage;
  readonly status: StageTraceStatus;
  readonly durationMs: number;
  readonly inputSummary: Readonly<Record<string, unknown>>;
  readonly outputSummary: Readonly<Record<string, unknown>>;
  readonly metrics: Readonly<Record<string, number>>;
  readonly blockedReason: string | null;
}

export interface PipelineHooks {
  readonly onStageStart?: (stage: PipelineStage, meta: StageStartMeta) => void;
  readonly onStageComplete?: (stage: PipelineStage, record: StageTraceRecord) => void;
  readonly stopAt?: PipelineStage;
  readonly promptOverride?: LocalPromptOverride;
}

export interface AudioPostProcessAdapter {
  processSegment(input: Uint8Array, opts: AudioPostProcessOptions): Promise<ProcessedAudioSegment>;
}

export class PipelinePolicyError extends Error {
  readonly errorCode: string;

  constructor(errorCode: string, message: string) {
    super(message.startsWith(errorCode) ? message : `${errorCode}: ${message}`);
    this.name = "PipelinePolicyError";
    this.errorCode = errorCode;
  }
}

export interface ConvergedPipelineDeps {
  readonly llmSubstrate?: LlmSubstrate;
  readonly directorEngine?: DirectorEngine;
  readonly moderationPort?: ModerationPort;
  readonly clusterSelector?: ClusterSelectorPort;
  readonly translator?: VerbatimTranslatorPort;
  readonly semanticVerifier?: SemanticEquivalenceVerifierPort;
  readonly runtimeParams?: EditorialRuntimeParams;
  readonly voicesConfig?: VoicesConfig;
  readonly ttsGateway?: HedgedTtsGateway;
  readonly ttsAdaptersByProvider?: ReadonlyMap<string, TtsProviderAdapter>;
  readonly defaultTtsAdapter?: TtsProviderAdapter;
  readonly cacheRepo?: DualDomainCacheRepository;
  readonly audioPostProcessor?: AudioPostProcessAdapter;
  readonly defaultAudioCodecProfile?: string;
  readonly providerModelMap?: Readonly<Record<string, string>>;
  readonly circuitBreaker?: LlmCircuitBreaker;
  readonly nowMs?: () => number;
}

export interface ConvergedPipelineInput {
  readonly ephemeralTaskId: string;
  readonly callerSource: PipelineCallerSource;
  readonly regionCode: RegionCode;
  readonly postId: string;
  readonly cacheDomain: CacheDomain;
  readonly accountScopeHash?: string | null;
  readonly languagePrefs: EditorialLanguagePrefs;
  readonly directorPrefs: EditorialDirectorPrefs;
  readonly units: readonly EditorialUnit[];
  readonly signal?: AbortSignal;
}

export interface PreparedPipelineUtterance {
  readonly utterance: PlannedStreamUtterance;
  readonly prepared: PreparedTtsSynthesisInput;
}

export interface SynthesizedPipelineUtterance {
  readonly utterance: PlannedStreamUtterance;
  readonly prepared: PreparedTtsSynthesisInput;
  readonly cacheHit: boolean;
  readonly providerId: string;
  readonly modelId: string;
  readonly resolvedVoiceId: string;
  readonly gainDb: number;
  readonly peakLimitDbtp: number;
  readonly audioBytes: Uint8Array;
  readonly contentType: string;
  readonly billedChars: number;
  readonly billedTokens: number;
  readonly failoverFrom: string | null;
  readonly latencyMs: number;
}

export interface ProcessedPipelineUtterance {
  readonly utterance: PlannedStreamUtterance;
  readonly providerId: string;
  readonly resolvedVoiceId: string;
  readonly cacheHit: boolean;
  readonly segment: ProcessedAudioSegment;
}

export interface ConvergedPipelineResult {
  readonly ephemeralTaskId: string;
  readonly callerSource: PipelineCallerSource;
  readonly regionCode: RegionCode;
  readonly status: ConvergedPipelineStatus;
  readonly stoppedAt: PipelineStage | null;
  readonly blockedReason: string | null;
  readonly traces: readonly StageTraceRecord[];
  readonly canonicalUnits: readonly EditorialUnit[];
  readonly rerankedUnitIds: readonly string[];
  readonly blockedUnitIds: readonly string[];
  readonly scriptPlan: VerifiedScriptPlan | null;
  readonly plannedUtterances: readonly PlannedStreamUtterance[];
  readonly preparedUtterances: readonly PreparedPipelineUtterance[];
  readonly synthesizedUtterances: readonly SynthesizedPipelineUtterance[];
  readonly processedUtterances: readonly ProcessedPipelineUtterance[];
  readonly totalDurationMs: number;
}

const DEFAULT_AUDIO_CODEC_PROFILE = "aac_lc_24k_mono_64k";
const DEFAULT_PROVIDER_MODELS: Readonly<Record<string, string>> = {
  dashscope: "cosyvoice-v2",
  volcengine: "seed-tts-1.0",
  minimax: "speech-02-hd",
  openai: "gpt-4o-mini-tts",
  elevenlabs: "eleven_multilingual_v2",
  "google-tts": "chirp3-hd",
};

function createSyntheticDefaultTtsAdapter(): TtsProviderAdapter {
  return async (req) => {
    const payload = Buffer.from(`synthetic:${req.resolvedVoiceId}:${req.sanitizedText}`, "utf8");
    return {
      audioBytes: new Uint8Array(payload),
      contentType: "audio/mp4",
      billedTokens: Math.max(1, Math.ceil(req.sanitizedText.length / 4)),
    };
  };
}

function createPassthroughPostProcessor(): AudioPostProcessAdapter {
  return {
    async processSegment(input, opts): Promise<ProcessedAudioSegment> {
      const watermark = buildWatermarkSpec(opts.regionCode, opts.contentId);
      const audioSha256 = crypto.createHash("sha256").update(input).digest("hex");
      const wavDurationMs = parseWavDurationMs(input);
      const fallbackDurationMs = Math.max(1_000, Math.min(45_000, input.byteLength * 20));
      const audioDurationMs = wavDurationMs ?? fallbackDurationMs;
      const sampleRateHz = opts.sampleRateHz ?? 24_000;
      const audioBitrate = opts.audioBitrate ?? "64k";
      const recomputedTextHash =
        opts.unitForTextHash !== undefined
          ? prepareTtsSynthesisInput(opts.unitForTextHash).serverTextSha256
          : undefined;

      return {
        audioBuffer: Uint8Array.from(input),
        audioBytes: input.byteLength,
        audioDurationMs,
        audioSha256,
        audioCodecProfile: `aac_lc_${Math.round(sampleRateHz / 1000)}k_mono_${audioBitrate}`,
        contentType: "audio/mp4",
        watermarkTag: watermark.metadataCommentTag,
        watermarkProfile: watermark.regionWatermarkProfile,
        ...(recomputedTextHash !== undefined ? { serverTextSha256: recomputedTextHash } : {}),
      };
    },
  };
}

function resolveTargetLangCode(rawLang: string, regionCode: RegionCode): TargetLanguageCode {
  const parsed = TargetLanguageCodeSchema.safeParse(rawLang);
  if (parsed.success) {
    return parsed.data;
  }
  return regionCode === "CN-Region" ? "zh-CN" : "en-US";
}

function canonicalizeSingleUnit(unit: EditorialUnit): EditorialUnit {
  const cleaned = cleanCanonicalText(unit.cleanText);
  return { ...unit, cleanText: cleaned };
}

function isMainUnit(unit: EditorialUnit): boolean {
  return unit.unitKind === "POST_BODY" || unit.unitKind === "VIDEO_TRANSCRIPT";
}

interface VoiceSlotAllocatorState {
  readonly authorSlots: Map<string, string>;
  nextSlotIdx: number;
  lastSlot: string;
}

function allocateNetizenSlot(
  authorId: string,
  slotCount: number,
  state: VoiceSlotAllocatorState,
): string {
  const existing = state.authorSlots.get(authorId);
  if (existing !== undefined && existing !== state.lastSlot) {
    return existing;
  }
  let candidate = `NETIZEN_SLOT_${state.nextSlotIdx % slotCount}`;
  if (candidate === state.lastSlot && slotCount > 1) {
    state.nextSlotIdx += 1;
    candidate = `NETIZEN_SLOT_${state.nextSlotIdx % slotCount}`;
  }
  state.nextSlotIdx += 1;
  state.authorSlots.set(authorId, candidate);
  return candidate;
}

function resolveUnitVoiceSlot(
  unit: VerifiedScriptUnit,
  slotCount: number,
  state: VoiceSlotAllocatorState,
): string {
  if (unit.utteranceKind === "HOST_TRANSITION") {
    return "HOST_PRIMARY";
  }
  if (unit.isOp) {
    return "OP_DEDICATED";
  }
  return allocateNetizenSlot(unit.authorId, slotCount, state);
}

function resolvePlannedUnitHash(unit: VerifiedScriptUnit, fallbackUnitId: string): string {
  if (unit.textSha256.length === 64) {
    return unit.textSha256;
  }
  return computeUnitHashV2({
    unitId: fallbackUnitId,
    authorId: unit.authorId,
    cleanText: unit.displayText,
  });
}

function assignVoiceSlots(
  units: readonly VerifiedScriptUnit[],
  kVoice: number,
): PlannedStreamUtterance[] {
  const slotCount = Math.max(1, kVoice);
  const state: VoiceSlotAllocatorState = {
    authorSlots: new Map<string, string>(),
    nextSlotIdx: 0,
    lastSlot: "",
  };

  return units.map((unit) => {
    const voiceSlot = resolveUnitVoiceSlot(unit, slotCount, state);
    state.lastSlot = voiceSlot;
    const resolvedUnitId = unit.unitId || `host_${unit.utteranceSeq}`;
    return {
      utteranceSeq: unit.utteranceSeq,
      utteranceId: `utt_${unit.ephemeralTaskId}_${unit.utteranceSeq}`,
      chapterId: unit.chapterId,
      chapterTitle: unit.chapterTitle,
      utteranceKind: unit.utteranceKind,
      unitId: resolvedUnitId,
      authorId: unit.authorId,
      voiceSlot,
      emotion: unit.emotion,
      pauseBeforeMs: unit.pauseBeforeMs,
      displayText: unit.displayText,
      ttsText: unit.ttsText,
      textSha256: resolvePlannedUnitHash(unit, resolvedUnitId),
    };
  });
}

function buildCandidatesForSlot(
  bindings: readonly ResolvedVoiceBinding[],
  deps: ConvergedPipelineDeps,
  providerModelMap: Readonly<Record<string, string>>,
): TtsProviderCandidate[] {
  const hasExplicitMap =
    deps.ttsAdaptersByProvider !== undefined && deps.ttsAdaptersByProvider.size > 0;
  const fallbackAdapter =
    deps.defaultTtsAdapter ?? (hasExplicitMap ? undefined : createSyntheticDefaultTtsAdapter());
  const candidates: TtsProviderCandidate[] = [];

  for (const binding of bindings) {
    const adapter = deps.ttsAdaptersByProvider?.get(binding.providerId) ?? fallbackAdapter;
    if (adapter === undefined) {
      continue;
    }
    candidates.push({
      providerId: binding.providerId,
      modelId: providerModelMap[binding.providerId] ?? binding.providerId,
      resolvedVoiceId: binding.resolvedVoiceId,
      gainDb: binding.gainDb,
      peakLimitDbtp: binding.peakLimitDbtp,
      adapter,
    });
  }
  return candidates;
}

function resolveDirectorBlockedReason(
  plan: VerifiedScriptPlan,
  plannedCount: number,
): string | null {
  if (plan.status === "ABORTED") {
    return plan.abortReason ?? "DIRECTOR_PLAN_ABORTED";
  }
  if (plan.guardMetrics.droppedHashMismatchCount > 0) {
    return "INTEGRITY_HASH_MISMATCH";
  }
  return plannedCount === 0 ? "DIRECTOR_EMPTY_PLAN" : null;
}

function buildSynthesizedFromHedged(
  item: PreparedPipelineUtterance,
  synth: HedgedTtsResult,
): SynthesizedPipelineUtterance {
  return {
    utterance: item.utterance,
    prepared: item.prepared,
    cacheHit: false,
    providerId: synth.providerId,
    modelId: synth.modelId,
    resolvedVoiceId: synth.resolvedVoiceId,
    gainDb: synth.gainDb,
    peakLimitDbtp: synth.peakLimitDbtp,
    audioBytes: synth.audioBytes,
    contentType: synth.contentType,
    billedChars: synth.billedChars,
    billedTokens: synth.billedTokens,
    failoverFrom: synth.failoverFrom,
    latencyMs: synth.latencyMs,
  };
}

function assertHooksPolicy(
  callerSource: PipelineCallerSource,
  hooks: PipelineHooks | undefined,
): void {
  if (hooks?.promptOverride !== undefined && !callerSource.startsWith("workbench_")) {
    throw new PipelinePolicyError(
      "PROMPT_OVERRIDE_FORBIDDEN",
      "Local prompt override is strictly restricted to workbench_* callers",
    );
  }
}

interface PipelineRunState {
  readonly traces: StageTraceRecord[];
  canonicalUnits: readonly EditorialUnit[];
  rerankedUnits: readonly EditorialUnit[];
  rerankedUnitIds: readonly string[];
  compliantUnits: readonly EditorialUnit[];
  blockedUnitIds: readonly string[];
  scriptPlan: VerifiedScriptPlan | null;
  plannedUtterances: readonly PlannedStreamUtterance[];
  preparedUtterances: readonly PreparedPipelineUtterance[];
  synthesizedUtterances: readonly SynthesizedPipelineUtterance[];
  processedUtterances: readonly ProcessedPipelineUtterance[];
}

function createInitialState(): PipelineRunState {
  return {
    traces: [],
    canonicalUnits: [],
    rerankedUnits: [],
    rerankedUnitIds: [],
    compliantUnits: [],
    blockedUnitIds: [],
    scriptPlan: null,
    plannedUtterances: [],
    preparedUtterances: [],
    synthesizedUtterances: [],
    processedUtterances: [],
  };
}

function buildFinalResult(
  input: ConvergedPipelineInput,
  state: PipelineRunState,
  status: ConvergedPipelineStatus,
  stoppedAt: PipelineStage | null,
  blockedReason: string | null,
  startedAtMs: number,
  nowMs: () => number,
): ConvergedPipelineResult {
  return {
    ephemeralTaskId: input.ephemeralTaskId,
    callerSource: input.callerSource,
    regionCode: input.regionCode,
    status,
    stoppedAt,
    blockedReason,
    traces: [...state.traces],
    canonicalUnits: state.canonicalUnits,
    rerankedUnitIds: state.rerankedUnitIds,
    blockedUnitIds: state.blockedUnitIds,
    scriptPlan: state.scriptPlan,
    plannedUtterances: state.plannedUtterances,
    preparedUtterances: state.preparedUtterances,
    synthesizedUtterances: state.synthesizedUtterances,
    processedUtterances: state.processedUtterances,
    totalDurationMs: Math.max(0, nowMs() - startedAtMs),
  };
}

export class ConvergedPipelineEngine {
  readonly #deps: ConvergedPipelineDeps;
  readonly #circuitBreaker: LlmCircuitBreaker;
  readonly #ttsGateway: HedgedTtsGateway;
  readonly #moderationPort: ModerationPort;
  readonly #postProcessor: AudioPostProcessAdapter;
  readonly #runtimeParams: EditorialRuntimeParams;
  readonly #providerModelMap: Readonly<Record<string, string>>;
  readonly #codecProfile: string;
  readonly #nowMs: () => number;

  constructor(deps: ConvergedPipelineDeps = {}) {
    this.#deps = deps;
    this.#circuitBreaker =
      deps.circuitBreaker ??
      deps.ttsGateway?.circuitBreaker ??
      deps.llmSubstrate?.circuitBreaker ??
      new LlmCircuitBreaker();
    this.#ttsGateway =
      deps.ttsGateway ??
      new HedgedTtsGateway({
        hedgeMs: 850,
        ttsTimeoutMs: 5_000,
        circuitBreaker: this.#circuitBreaker,
      });
    this.#moderationPort = deps.moderationPort ?? new DeterministicRegionalModerator();
    this.#postProcessor = deps.audioPostProcessor ?? createPassthroughPostProcessor();
    this.#runtimeParams = deps.runtimeParams ?? loadEditorialRuntimeParams();
    this.#providerModelMap = { ...DEFAULT_PROVIDER_MODELS, ...(deps.providerModelMap ?? {}) };
    this.#codecProfile = deps.defaultAudioCodecProfile ?? DEFAULT_AUDIO_CODEC_PROFILE;
    this.#nowMs = deps.nowMs ?? (() => Date.now());
  }

  get circuitBreaker(): LlmCircuitBreaker {
    return this.#circuitBreaker;
  }

  get ttsGateway(): HedgedTtsGateway {
    return this.#ttsGateway;
  }

  async run(
    input: ConvergedPipelineInput,
    hooks?: PipelineHooks,
  ): Promise<ConvergedPipelineResult> {
    assertHooksPolicy(input.callerSource, hooks);
    const runStartMs = this.#nowMs();
    const state = createInitialState();

    const stages: readonly (readonly [
      PipelineStage,
      () => Promise<{ readonly haltStatus?: ConvergedPipelineStatus; readonly reason?: string }>,
    ])[] = [
      ["canonicalize", () => this.#runCanonicalizeStage(input, state, hooks)],
      ["rerank", () => this.#runRerankStage(input, state, hooks)],
      ["moderation", () => this.#runModerationStage(input, state, hooks)],
      ["director", () => this.#runDirectorStage(input, state, hooks)],
      ["tts_sanitize", () => this.#runTtsSanitizeStage(input, state, hooks)],
      ["tts_synthesize", () => this.#runTtsSynthesizeStage(input, state, hooks)],
      ["audio_postproc", () => this.#runAudioPostprocStage(input, state, hooks)],
    ];

    for (const [stage, executor] of stages) {
      if (input.signal?.aborted) {
        return buildFinalResult(
          input,
          state,
          "ABORTED",
          null,
          "SIGNAL_ABORTED",
          runStartMs,
          this.#nowMs,
        );
      }
      const outcome = await executor();
      if (outcome.haltStatus !== undefined) {
        return buildFinalResult(
          input,
          state,
          outcome.haltStatus,
          null,
          outcome.reason ?? null,
          runStartMs,
          this.#nowMs,
        );
      }
      if (hooks?.stopAt === stage) {
        return buildFinalResult(
          input,
          state,
          "STOPPED_AT_HOOK",
          stage,
          null,
          runStartMs,
          this.#nowMs,
        );
      }
    }

    return buildFinalResult(input, state, "COMPLETED", null, null, runStartMs, this.#nowMs);
  }

  #emitStart(
    stage: PipelineStage,
    input: ConvergedPipelineInput,
    inputCount: number,
    hooks?: PipelineHooks,
  ): number {
    const startedAtEpochMs = this.#nowMs();
    hooks?.onStageStart?.(stage, {
      ephemeralTaskId: input.ephemeralTaskId,
      callerSource: input.callerSource,
      regionCode: input.regionCode,
      stageIndex: PIPELINE_STAGES.indexOf(stage),
      startedAtEpochMs,
      inputCount,
    });
    return startedAtEpochMs;
  }

  #emitComplete(state: PipelineRunState, record: StageTraceRecord, hooks?: PipelineHooks): void {
    state.traces.push(record);
    hooks?.onStageComplete?.(record.stage, record);
  }

  async #runCanonicalizeStage(
    input: ConvergedPipelineInput,
    state: PipelineRunState,
    hooks?: PipelineHooks,
  ): Promise<{ readonly haltStatus?: ConvergedPipelineStatus; readonly reason?: string }> {
    const startedMs = this.#emitStart("canonicalize", input, input.units.length, hooks);
    let modifiedCount = 0;
    const canonicalized = input.units.map((unit) => {
      const next = canonicalizeSingleUnit(unit);
      if (next.cleanText !== unit.cleanText) {
        modifiedCount += 1;
      }
      return next;
    });
    state.canonicalUnits = canonicalized;
    this.#emitComplete(
      state,
      {
        stage: "canonicalize",
        status: "COMPLETED",
        durationMs: Math.max(0, this.#nowMs() - startedMs),
        inputSummary: { unit_count: input.units.length },
        outputSummary: {
          canonical_unit_count: canonicalized.length,
          normalized_text_count: modifiedCount,
        },
        metrics: { unit_count: canonicalized.length, normalized_count: modifiedCount },
        blockedReason: null,
      },
      hooks,
    );
    return {};
  }

  async #runRerankStage(
    input: ConvergedPipelineInput,
    state: PipelineRunState,
    hooks?: PipelineHooks,
  ): Promise<{ readonly haltStatus?: ConvergedPipelineStatus; readonly reason?: string }> {
    const startedMs = this.#emitStart("rerank", input, state.canonicalUnits.length, hooks);
    const rerankOutcome = rerankCommentUnits({
      units: state.canonicalUnits,
      prefs: input.directorPrefs,
      options: {
        reranker: this.#runtimeParams.reranker,
        selection: this.#runtimeParams.selection,
      },
    });
    const mainUnits = state.canonicalUnits.filter(isMainUnit);
    const selectedComments = rerankOutcome.selected.map((s) => s.unit);
    state.rerankedUnits = [...mainUnits, ...selectedComments];
    state.rerankedUnitIds = state.rerankedUnits.map((u) => u.unitId);

    this.#emitComplete(
      state,
      {
        stage: "rerank",
        status: "COMPLETED",
        durationMs: Math.max(0, this.#nowMs() - startedMs),
        inputSummary: { candidate_unit_count: state.canonicalUnits.length },
        outputSummary: {
          selected_unit_ids: state.rerankedUnitIds,
          filtered_out_count: rerankOutcome.filteredOutUnitIds.length,
        },
        metrics: {
          selected_count: state.rerankedUnits.length,
          filtered_out_count: rerankOutcome.filteredOutUnitIds.length,
        },
        blockedReason: null,
      },
      hooks,
    );
    return {};
  }

  async #runModerationStage(
    input: ConvergedPipelineInput,
    state: PipelineRunState,
    hooks?: PipelineHooks,
  ): Promise<{ readonly haltStatus?: ConvergedPipelineStatus; readonly reason?: string }> {
    const startedMs = this.#emitStart("moderation", input, state.rerankedUnits.length, hooks);
    const compliant: EditorialUnit[] = [];
    const blockedIds: string[] = [];
    let mainBlockedReason: string | null = null;

    for (const unit of state.rerankedUnits) {
      const verdict = await this.#moderationPort.checkPreTtsCompliance(
        input.regionCode,
        unit.cleanText,
      );
      if (verdict.compliant) {
        compliant.push(unit);
        continue;
      }
      blockedIds.push(unit.unitId);
      if (isMainUnit(unit)) {
        mainBlockedReason = verdict.reason ?? "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED";
        break;
      }
    }

    state.compliantUnits = mainBlockedReason !== null ? [] : compliant;
    state.blockedUnitIds = blockedIds;
    const hardBlockedReason =
      mainBlockedReason ?? (compliant.length === 0 ? "ALL_UNITS_COMPLIANCE_BLOCKED" : null);

    this.#emitComplete(
      state,
      {
        stage: "moderation",
        status: hardBlockedReason !== null ? "BLOCKED" : "COMPLETED",
        durationMs: Math.max(0, this.#nowMs() - startedMs),
        inputSummary: { checked_unit_count: state.rerankedUnits.length },
        outputSummary: {
          compliant_unit_count: state.compliantUnits.length,
          blocked_unit_ids: blockedIds,
        },
        metrics: {
          compliant_count: state.compliantUnits.length,
          blocked_count: blockedIds.length,
        },
        blockedReason: hardBlockedReason,
      },
      hooks,
    );

    if (hardBlockedReason !== null) {
      return { haltStatus: "BLOCKED", reason: hardBlockedReason };
    }
    return {};
  }

  #buildDirectorDeps(input: ConvergedPipelineInput, hooks?: PipelineHooks): EditorialDependencies {
    const promptOverride =
      hooks?.promptOverride !== undefined && input.callerSource.startsWith("workbench_")
        ? hooks.promptOverride
        : undefined;
    return {
      runtimeParams: this.#runtimeParams,
      ...(this.#deps.moderationPort !== undefined
        ? { regionalModerator: this.#deps.moderationPort }
        : {}),
      ...(this.#deps.llmSubstrate !== undefined ? { llmSubstrate: this.#deps.llmSubstrate } : {}),
      ...(this.#deps.clusterSelector !== undefined
        ? { clusterSelector: this.#deps.clusterSelector }
        : {}),
      ...(this.#deps.translator !== undefined ? { translator: this.#deps.translator } : {}),
      ...(this.#deps.semanticVerifier !== undefined
        ? { semanticVerifier: this.#deps.semanticVerifier }
        : {}),
      ...(promptOverride !== undefined ? { promptOverride } : {}),
    };
  }

  async #runDirectorStage(
    input: ConvergedPipelineInput,
    state: PipelineRunState,
    hooks?: PipelineHooks,
  ): Promise<{ readonly haltStatus?: ConvergedPipelineStatus; readonly reason?: string }> {
    const startedMs = this.#emitStart("director", input, state.compliantUnits.length, hooks);
    const editorialDeps = this.#buildDirectorDeps(input, hooks);
    const directorEngine = this.#deps.directorEngine ?? new DirectorEngine(editorialDeps);
    const ctx: EditorialContext = {
      ephemeralTaskId: input.ephemeralTaskId,
      regionCode: input.regionCode,
      postId: input.postId,
      callerSource: input.callerSource,
      languagePrefs: input.languagePrefs,
      directorPrefs: input.directorPrefs,
      units: [...state.compliantUnits],
    };

    const plan = await directorEngine.run(ctx, editorialDeps);
    state.scriptPlan = plan;
    const planned =
      plan.status === "COMPLETED"
        ? assignVoiceSlots(plan.units, this.#runtimeParams.synthesis.kVoice)
        : [];
    const blockedReason = resolveDirectorBlockedReason(plan, planned.length);
    state.plannedUtterances = blockedReason === null ? planned : [];

    this.#emitComplete(
      state,
      {
        stage: "director",
        status: blockedReason !== null ? "BLOCKED" : "COMPLETED",
        durationMs: Math.max(0, this.#nowMs() - startedMs),
        inputSummary: {
          unit_count: state.compliantUnits.length,
          prompt_version_tag: hooks?.promptOverride?.promptVersionTag ?? "default",
        },
        outputSummary: {
          plan_status: plan.status,
          emitted_utterance_count: state.plannedUtterances.length,
          detected_source_lang: plan.sessionMeta.detectedSourceLang,
          effective_target_lang: plan.sessionMeta.effectiveTargetLang,
          need_translation: plan.sessionMeta.needTranslation,
          fallback_used: plan.fallbackUsed,
        },
        metrics: {
          emitted_count: state.plannedUtterances.length,
          dropped_compliance_count: plan.guardMetrics.droppedComplianceCount,
          dropped_hash_mismatch_count: plan.guardMetrics.droppedHashMismatchCount,
          host_fallback_count: plan.guardMetrics.hostFallbackCount,
        },
        blockedReason,
      },
      hooks,
    );

    if (blockedReason !== null) {
      return { haltStatus: "BLOCKED", reason: blockedReason };
    }
    return {};
  }

  async #runTtsSanitizeStage(
    input: ConvergedPipelineInput,
    state: PipelineRunState,
    hooks?: PipelineHooks,
  ): Promise<{ readonly haltStatus?: ConvergedPipelineStatus; readonly reason?: string }> {
    const startedMs = this.#emitStart("tts_sanitize", input, state.plannedUtterances.length, hooks);
    let modifiedCount = 0;
    let totalBilledChars = 0;
    const preparedList: PreparedPipelineUtterance[] = [];

    for (const utterance of state.plannedUtterances) {
      const prepared = prepareTtsSynthesisInput({
        unitId: utterance.unitId,
        authorId: utterance.authorId,
        displayText: utterance.displayText,
        rawTtsText: utterance.ttsText,
      });
      if (prepared.sanitizedModified) {
        modifiedCount += 1;
      }
      totalBilledChars += prepared.billedChars;
      preparedList.push({ utterance, prepared });
    }
    state.preparedUtterances = preparedList;

    this.#emitComplete(
      state,
      {
        stage: "tts_sanitize",
        status: "COMPLETED",
        durationMs: Math.max(0, this.#nowMs() - startedMs),
        inputSummary: { utterance_count: state.plannedUtterances.length },
        outputSummary: {
          prepared_count: preparedList.length,
          sanitized_modified_count: modifiedCount,
          total_billed_chars: totalBilledChars,
        },
        metrics: {
          prepared_count: preparedList.length,
          sanitized_modified_count: modifiedCount,
          total_billed_chars: totalBilledChars,
        },
        blockedReason: null,
      },
      hooks,
    );
    return {};
  }

  async #synthesizeViaCache(params: {
    readonly input: ConvergedPipelineInput;
    readonly item: PreparedPipelineUtterance;
    readonly primaryBinding: ResolvedVoiceBinding;
    readonly candidates: readonly TtsProviderCandidate[];
    readonly targetLang: TargetLanguageCode;
    readonly cacheRepo: DualDomainCacheRepository;
  }): Promise<SynthesizedPipelineUtterance> {
    const cacheKey = buildAudioSliceCacheKey({
      serverTextSha256: params.item.prepared.serverTextSha256,
      targetLang: params.targetLang,
      providerId: params.primaryBinding.providerId,
      resolvedVoiceId: params.primaryBinding.resolvedVoiceId,
      emotion: params.item.utterance.emotion,
      regionWatermarkProfile: buildRegionWatermarkProfile(params.input.regionCode),
      audioCodecProfile: this.#codecProfile,
    });
    let freshSynth: HedgedTtsResult | null = null;
    const cached = await params.cacheRepo.getOrCompute(
      {
        cacheKey,
        cacheDomain: params.input.cacheDomain,
        artifactKind: "AUDIO_SLICE",
        requesterAccountScopeHash:
          params.input.cacheDomain === "PRIVATE" ? (params.input.accountScopeHash ?? null) : null,
      },
      async () => {
        const synth = await this.#invokeGateway(
          params.input,
          params.item,
          params.targetLang,
          params.candidates,
        );
        freshSynth = synth;
        return {
          providerId: synth.providerId,
          resolvedVoiceId: synth.resolvedVoiceId,
          audioDurationMs: parseWavDurationMs(synth.audioBytes) ?? 1_500,
          serverTextSha256: params.item.prepared.serverTextSha256,
          audioSha256: crypto.createHash("sha256").update(synth.audioBytes).digest("hex"),
          contentType: synth.contentType,
          payload: synth.audioBytes,
        };
      },
    );
    const resolvedSynth = freshSynth as HedgedTtsResult | null;
    const fallbackModel =
      this.#providerModelMap[cached.record.providerId] ?? cached.record.providerId;
    return {
      utterance: params.item.utterance,
      prepared: params.item.prepared,
      cacheHit: cached.hit,
      providerId: cached.record.providerId,
      modelId: resolvedSynth?.modelId ?? fallbackModel,
      resolvedVoiceId: cached.record.resolvedVoiceId ?? params.primaryBinding.resolvedVoiceId,
      gainDb: resolvedSynth?.gainDb ?? params.primaryBinding.gainDb,
      peakLimitDbtp: resolvedSynth?.peakLimitDbtp ?? params.primaryBinding.peakLimitDbtp,
      audioBytes: cached.payload,
      contentType: resolvedSynth?.contentType ?? "audio/mp4",
      billedChars: params.item.prepared.billedChars,
      billedTokens: resolvedSynth?.billedTokens ?? 0,
      failoverFrom: resolvedSynth?.failoverFrom ?? null,
      latencyMs: resolvedSynth?.latencyMs ?? 0,
    };
  }

  #invokeGateway(
    input: ConvergedPipelineInput,
    item: PreparedPipelineUtterance,
    targetLang: TargetLanguageCode,
    candidates: readonly TtsProviderCandidate[],
  ): Promise<HedgedTtsResult> {
    return this.#ttsGateway.synthesize({
      ephemeralTaskId: input.ephemeralTaskId,
      callerSource: input.callerSource,
      sanitizedText: item.prepared.sanitizedTtsText,
      billedChars: item.prepared.billedChars,
      targetLang,
      emotion: item.utterance.emotion,
      candidates,
      ...(input.signal !== undefined ? { signal: input.signal } : {}),
    });
  }

  async #synthesizeSingleUtterance(
    input: ConvergedPipelineInput,
    item: PreparedPipelineUtterance,
    voicesConfig: VoicesConfig,
    targetLang: TargetLanguageCode,
  ): Promise<SynthesizedPipelineUtterance> {
    const bindings = resolveVoiceSlotCandidates(voicesConfig, item.utterance.voiceSlot, targetLang);
    const primaryBinding = bindings[0];
    if (primaryBinding === undefined) {
      throw new Error(`VOICE_BINDING_NOT_FOUND:${item.utterance.voiceSlot}`);
    }
    const candidates = buildCandidatesForSlot(bindings, this.#deps, this.#providerModelMap);
    if (this.#deps.cacheRepo !== undefined) {
      return this.#synthesizeViaCache({
        input,
        item,
        primaryBinding,
        candidates,
        targetLang,
        cacheRepo: this.#deps.cacheRepo,
      });
    }
    const synth = await this.#invokeGateway(input, item, targetLang, candidates);
    return buildSynthesizedFromHedged(item, synth);
  }

  async #runTtsSynthesizeStage(
    input: ConvergedPipelineInput,
    state: PipelineRunState,
    hooks?: PipelineHooks,
  ): Promise<{ readonly haltStatus?: ConvergedPipelineStatus; readonly reason?: string }> {
    const startedMs = this.#emitStart(
      "tts_synthesize",
      input,
      state.preparedUtterances.length,
      hooks,
    );
    const voicesConfig = this.#deps.voicesConfig ?? loadRegionConfigSet(input.regionCode).voices;
    const rawTargetLang =
      state.scriptPlan?.sessionMeta.effectiveTargetLang ?? input.languagePrefs.targetLang;
    const targetLang = resolveTargetLangCode(rawTargetLang, input.regionCode);

    const synthesized: SynthesizedPipelineUtterance[] = [];
    let cacheHits = 0;
    try {
      for (const item of state.preparedUtterances) {
        if (input.signal?.aborted) {
          throw new Error("TTS_ABORTED");
        }
        const out = await this.#synthesizeSingleUtterance(input, item, voicesConfig, targetLang);
        if (out.cacheHit) {
          cacheHits += 1;
        }
        synthesized.push(out);
      }
    } catch (err) {
      const reason = scrubSecrets(err instanceof Error ? err.message : String(err));
      this.#emitComplete(
        state,
        {
          stage: "tts_synthesize",
          status: "FAILED",
          durationMs: Math.max(0, this.#nowMs() - startedMs),
          inputSummary: { utterance_count: state.preparedUtterances.length },
          outputSummary: { synthesized_count: synthesized.length, cache_hits: cacheHits },
          metrics: { synthesized_count: synthesized.length, cache_hits: cacheHits },
          blockedReason: reason,
        },
        hooks,
      );
      return { haltStatus: "ABORTED", reason };
    }

    state.synthesizedUtterances = synthesized;
    this.#emitComplete(
      state,
      {
        stage: "tts_synthesize",
        status: "COMPLETED",
        durationMs: Math.max(0, this.#nowMs() - startedMs),
        inputSummary: { utterance_count: state.preparedUtterances.length },
        outputSummary: {
          synthesized_count: synthesized.length,
          cache_hits: cacheHits,
          providers_used: Array.from(new Set(synthesized.map((s) => s.providerId))),
        },
        metrics: { synthesized_count: synthesized.length, cache_hits: cacheHits },
        blockedReason: null,
      },
      hooks,
    );
    return {};
  }

  async #runAudioPostprocStage(
    input: ConvergedPipelineInput,
    state: PipelineRunState,
    hooks?: PipelineHooks,
  ): Promise<{ readonly haltStatus?: ConvergedPipelineStatus; readonly reason?: string }> {
    const startedMs = this.#emitStart(
      "audio_postproc",
      input,
      state.synthesizedUtterances.length,
      hooks,
    );
    const processed: ProcessedPipelineUtterance[] = [];
    let totalAudioDurationMs = 0;
    let totalAudioBytes = 0;

    try {
      for (const item of state.synthesizedUtterances) {
        if (input.signal?.aborted) {
          throw new Error("AUDIO_POSTPROC_ABORTED");
        }
        const segment = await this.#postProcessor.processSegment(item.audioBytes, {
          gainDb: item.gainDb,
          peakLimitDbtp: item.peakLimitDbtp,
          regionCode: input.regionCode,
          contentId: `${input.ephemeralTaskId}:${item.utterance.utteranceSeq}`,
          unitForTextHash: {
            unitId: item.utterance.unitId,
            authorId: item.utterance.authorId,
            displayText: item.utterance.displayText,
            rawTtsText: item.utterance.ttsText,
          },
          ...(input.signal !== undefined ? { signal: input.signal } : {}),
        });
        totalAudioDurationMs += segment.audioDurationMs;
        totalAudioBytes += segment.audioBytes;
        processed.push({
          utterance: item.utterance,
          providerId: item.providerId,
          resolvedVoiceId: item.resolvedVoiceId,
          cacheHit: item.cacheHit,
          segment,
        });
      }
    } catch (err) {
      const reason = scrubSecrets(err instanceof Error ? err.message : String(err));
      this.#emitComplete(
        state,
        {
          stage: "audio_postproc",
          status: "FAILED",
          durationMs: Math.max(0, this.#nowMs() - startedMs),
          inputSummary: { synthesized_count: state.synthesizedUtterances.length },
          outputSummary: {
            processed_count: processed.length,
            total_audio_duration_ms: totalAudioDurationMs,
            total_audio_bytes: totalAudioBytes,
          },
          metrics: {
            processed_count: processed.length,
            total_audio_duration_ms: totalAudioDurationMs,
            total_audio_bytes: totalAudioBytes,
          },
          blockedReason: reason,
        },
        hooks,
      );
      return { haltStatus: "ABORTED", reason };
    }

    state.processedUtterances = processed;
    this.#emitComplete(
      state,
      {
        stage: "audio_postproc",
        status: "COMPLETED",
        durationMs: Math.max(0, this.#nowMs() - startedMs),
        inputSummary: { synthesized_count: state.synthesizedUtterances.length },
        outputSummary: {
          processed_count: processed.length,
          total_audio_duration_ms: totalAudioDurationMs,
          total_audio_bytes: totalAudioBytes,
        },
        metrics: {
          processed_count: processed.length,
          total_audio_duration_ms: totalAudioDurationMs,
          total_audio_bytes: totalAudioBytes,
        },
        blockedReason: null,
      },
      hooks,
    );
    return {};
  }
}

export function runConvergedPipeline(
  input: ConvergedPipelineInput,
  deps: ConvergedPipelineDeps = {},
  hooks?: PipelineHooks,
): Promise<ConvergedPipelineResult> {
  return new ConvergedPipelineEngine(deps).run(input, hooks);
}
