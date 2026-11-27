import crypto from "node:crypto";
import type { VoicesConfig } from "@pcr/config-schema";
import type { EmotionTag, TargetLanguageCode } from "@pcr/contracts";
import {
  type CircuitBreakerOptions,
  LlmCircuitBreaker,
  type PipelineCallerSource,
} from "../llm-substrate/circuit-breaker.ts";
import { isWavBytes, normalizeStreamingWavHeader } from "./sanitizer.ts";

export interface ResolvedVoiceBinding {
  readonly voiceSlot: string;
  readonly providerId: string;
  readonly resolvedVoiceId: string;
  readonly targetLang: TargetLanguageCode;
  readonly gainDb: number;
  readonly peakLimitDbtp: number;
}

export interface AudioSliceCacheKeyInput {
  readonly serverTextSha256: string;
  readonly targetLang: TargetLanguageCode;
  readonly providerId: string;
  readonly resolvedVoiceId: string;
  readonly emotion: EmotionTag;
  readonly regionWatermarkProfile: string;
  readonly audioCodecProfile: string;
}

export interface TtsProviderInvokeRequest {
  readonly ephemeralTaskId: string;
  readonly sanitizedText: string;
  readonly resolvedVoiceId: string;
  readonly targetLang: TargetLanguageCode;
  readonly emotion: EmotionTag;
}

export interface TtsProviderRawResponse {
  readonly audioBytes: Uint8Array;
  readonly contentType: string;
  readonly billedTokens?: number;
}

export type TtsProviderAdapter = (
  req: TtsProviderInvokeRequest,
  signal: AbortSignal,
) => Promise<TtsProviderRawResponse>;

export interface TtsProviderCandidate {
  readonly providerId: string;
  readonly modelId: string;
  readonly resolvedVoiceId: string;
  readonly gainDb: number;
  readonly peakLimitDbtp: number;
  readonly adapter: TtsProviderAdapter;
}

export interface HedgedTtsRequest {
  readonly ephemeralTaskId: string;
  readonly callerSource: PipelineCallerSource;
  readonly sanitizedText: string;
  readonly billedChars: number;
  readonly targetLang: TargetLanguageCode;
  readonly emotion: EmotionTag;
  readonly candidates: readonly TtsProviderCandidate[];
  readonly signal?: AbortSignal;
}

export interface HedgedTtsResult {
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
  readonly failoverFromModelId: string | null;
  readonly hedgedExtraChars: number;
  readonly latencyMs: number;
}

export interface HedgedTtsGatewayOptions extends CircuitBreakerOptions {
  readonly hedgeMs: number;
  readonly ttsTimeoutMs: number;
  readonly circuitBreaker?: LlmCircuitBreaker;
}

export class TtsUnavailableFallbackError extends Error {
  readonly statusCode = 503;
  readonly errorCode = "SERVER_TTS_UNAVAILABLE_FALLBACK" as const;

  constructor(message = "All cloud TTS providers are unavailable or circuit-open") {
    super(message);
    this.name = "TtsUnavailableFallbackError";
  }
}

export class TtsAbortedError extends Error {
  readonly errorCode = "TTS_ABORTED" as const;

  constructor(message = "TTS synthesis aborted by caller") {
    super(message);
    this.name = "TtsAbortedError";
  }
}

export function resolveVoiceSlotCandidates(
  voicesConfig: VoicesConfig,
  voiceSlot: string,
  targetLang: TargetLanguageCode,
): ResolvedVoiceBinding[] {
  const exact = voicesConfig.voices.filter(
    (entry) => entry.voice_id === voiceSlot && entry.target_lang === targetLang,
  );
  const matched =
    exact.length > 0 ? exact : voicesConfig.voices.filter((entry) => entry.voice_id === voiceSlot);
  const fallback = matched.length > 0 ? matched : voicesConfig.voices.slice(0, 1);

  return fallback.map((entry) => ({
    voiceSlot: entry.voice_id,
    providerId: entry.provider_id,
    resolvedVoiceId: entry.resolved_voice_id,
    targetLang: entry.target_lang,
    gainDb: entry.gain_db,
    peakLimitDbtp: entry.peak_limit_dbtp,
  }));
}

export function resolvePrimaryVoiceBinding(
  voicesConfig: VoicesConfig,
  voiceSlot: string,
  targetLang: TargetLanguageCode,
): ResolvedVoiceBinding {
  const candidates = resolveVoiceSlotCandidates(voicesConfig, voiceSlot, targetLang);
  const primary = candidates[0];
  if (primary === undefined) {
    throw new Error(`VOICE_BINDING_NOT_FOUND: slot=${voiceSlot} lang=${targetLang}`);
  }
  return primary;
}

export function buildAudioSliceCacheKey(input: AudioSliceCacheKeyInput): string {
  const canonical = JSON.stringify({
    schema_ver: "v1",
    server_text_sha256: input.serverTextSha256,
    target_lang: input.targetLang,
    provider_id: input.providerId,
    resolved_voice_id: input.resolvedVoiceId,
    emotion_enum: input.emotion,
    region_watermark_profile: input.regionWatermarkProfile,
    audio_codec_profile: input.audioCodecProfile,
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

interface LinkedController {
  readonly controller: AbortController;
  readonly dispose: () => void;
}

function createLinkedAbortController(parent?: AbortSignal): LinkedController {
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

interface CandidateAttemptSuccess {
  readonly candidate: TtsProviderCandidate;
  readonly response: TtsProviderRawResponse;
}

function invokeCandidate(
  candidate: TtsProviderCandidate,
  req: HedgedTtsRequest,
  signal: AbortSignal,
): Promise<CandidateAttemptSuccess> {
  return candidate
    .adapter(
      {
        ephemeralTaskId: req.ephemeralTaskId,
        sanitizedText: req.sanitizedText,
        resolvedVoiceId: candidate.resolvedVoiceId,
        targetLang: req.targetLang,
        emotion: req.emotion,
      },
      signal,
    )
    .then((response) => ({ candidate, response }));
}

function normalizeAudioPayload(raw: Uint8Array): Uint8Array {
  return isWavBytes(raw) ? normalizeStreamingWavHeader(raw) : raw;
}

interface RaceOutcome {
  readonly winner: CandidateAttemptSuccess | null;
  readonly hedgedExtraChars: number;
  readonly failedProviders: readonly TtsProviderCandidate[];
}

interface HedgedPairContext {
  readonly primary: TtsProviderCandidate;
  readonly backup: TtsProviderCandidate | null;
  readonly req: HedgedTtsRequest;
  readonly hedgeMs: number;
  readonly sessionSignal: AbortSignal;
  readonly onFailure: (providerId: string) => void;
}

class HedgedPairRunner {
  readonly #ctx: HedgedPairContext;
  readonly #primaryLinked: LinkedController;
  readonly #backupLinked: LinkedController;
  readonly #failedProviders: TtsProviderCandidate[] = [];
  #settled = false;
  #hedgeFired = false;
  #hedgedExtraChars = 0;
  #primaryDone = false;
  #backupLaunched = false;
  #backupDone: boolean;
  #hedgeTimer: ReturnType<typeof setTimeout> | undefined;
  #onSessionAbort: (() => void) | null = null;
  #resolveRace: ((outcome: RaceOutcome) => void) | null = null;

  constructor(ctx: HedgedPairContext) {
    this.#ctx = ctx;
    this.#primaryLinked = createLinkedAbortController(ctx.sessionSignal);
    this.#backupLinked = createLinkedAbortController(ctx.sessionSignal);
    this.#backupDone = ctx.backup === null;
  }

  run(): Promise<RaceOutcome> {
    return new Promise<RaceOutcome>((resolve) => {
      this.#resolveRace = resolve;
      if (this.#ctx.sessionSignal.aborted) {
        this.#finish(null);
        return;
      }
      this.#onSessionAbort = () => this.#handleSessionAbort();
      this.#ctx.sessionSignal.addEventListener("abort", this.#onSessionAbort, { once: true });
      if (this.#ctx.backup !== null) {
        this.#hedgeTimer = setTimeout(() => this.#launchBackup(true), this.#ctx.hedgeMs);
      }
      invokeCandidate(this.#ctx.primary, this.#ctx.req, this.#primaryLinked.controller.signal).then(
        (success) => this.#finish(success),
        () => this.#onPrimaryFailed(),
      );
    });
  }

  #handleSessionAbort(): void {
    if (this.#settled) {
      return;
    }
    if (!this.#primaryDone) {
      this.#ctx.onFailure(this.#ctx.primary.providerId);
      this.#failedProviders.push(this.#ctx.primary);
    }
    if (this.#backupLaunched && !this.#backupDone && this.#ctx.backup !== null) {
      this.#ctx.onFailure(this.#ctx.backup.providerId);
      this.#failedProviders.push(this.#ctx.backup);
    }
    this.#finish(null);
  }

  #finish(winner: CandidateAttemptSuccess | null): void {
    if (this.#settled) {
      return;
    }
    this.#settled = true;
    if (this.#hedgeTimer !== undefined) {
      clearTimeout(this.#hedgeTimer);
    }
    if (this.#onSessionAbort !== null) {
      this.#ctx.sessionSignal.removeEventListener("abort", this.#onSessionAbort);
      this.#onSessionAbort = null;
    }
    this.#primaryLinked.controller.abort();
    this.#backupLinked.controller.abort();
    this.#primaryLinked.dispose();
    this.#backupLinked.dispose();
    this.#resolveRace?.({
      winner,
      hedgedExtraChars: this.#hedgedExtraChars,
      failedProviders: this.#failedProviders,
    });
  }

  #launchBackup(isConcurrentHedge: boolean): void {
    const backup = this.#ctx.backup;
    if (this.#settled || backup === null || this.#backupLaunched) {
      return;
    }
    if (this.#ctx.sessionSignal.aborted) {
      this.#backupDone = true;
      if (this.#primaryDone) {
        this.#finish(null);
      }
      return;
    }
    this.#backupLaunched = true;
    if (isConcurrentHedge) {
      this.#hedgeFired = true;
      this.#hedgedExtraChars = this.#ctx.req.billedChars;
    }
    invokeCandidate(backup, this.#ctx.req, this.#backupLinked.controller.signal).then(
      (success) => this.#finish(success),
      () => this.#onBackupFailed(backup),
    );
  }

  #onBackupFailed(backup: TtsProviderCandidate): void {
    this.#backupDone = true;
    if (this.#settled) {
      return;
    }
    this.#ctx.onFailure(backup.providerId);
    this.#failedProviders.push(backup);
    if (this.#primaryDone || this.#ctx.sessionSignal.aborted) {
      this.#finish(null);
    }
  }

  #onPrimaryFailed(): void {
    this.#primaryDone = true;
    if (this.#settled) {
      return;
    }
    if (this.#ctx.sessionSignal.aborted) {
      this.#finish(null);
      return;
    }
    this.#ctx.onFailure(this.#ctx.primary.providerId);
    this.#failedProviders.push(this.#ctx.primary);
    const shouldImmediateFailover =
      !this.#hedgeFired && this.#ctx.backup !== null && !this.#backupLaunched;
    if (shouldImmediateFailover) {
      if (this.#hedgeTimer !== undefined) {
        clearTimeout(this.#hedgeTimer);
      }
      this.#launchBackup(false);
      return;
    }
    if (this.#backupDone) {
      this.#finish(null);
    }
  }
}

export class HedgedTtsGateway {
  readonly #hedgeMs: number;
  readonly #ttsTimeoutMs: number;
  readonly circuitBreaker: LlmCircuitBreaker;

  constructor(options: HedgedTtsGatewayOptions) {
    this.#hedgeMs = Math.max(1, options.hedgeMs);
    this.#ttsTimeoutMs = Math.max(this.#hedgeMs + 1, options.ttsTimeoutMs);
    this.circuitBreaker = options.circuitBreaker ?? new LlmCircuitBreaker(options);
  }

  async synthesize(req: HedgedTtsRequest): Promise<HedgedTtsResult> {
    if (req.signal?.aborted) {
      throw new TtsAbortedError();
    }

    const eligible = req.candidates.filter((candidate) =>
      this.circuitBreaker.canExecute(req.callerSource, candidate.providerId),
    );
    const primary = eligible[0];
    if (primary === undefined) {
      throw new TtsUnavailableFallbackError();
    }

    const startedMs = Date.now();
    const sessionLinked = createLinkedAbortController(req.signal);
    const timeoutHandle = setTimeout(() => {
      sessionLinked.controller.abort(new Error("TTS_TIMEOUT"));
    }, this.#ttsTimeoutMs);

    try {
      const outcome = await new HedgedPairRunner({
        primary,
        backup: eligible[1] ?? null,
        req,
        hedgeMs: this.#hedgeMs,
        sessionSignal: sessionLinked.controller.signal,
        onFailure: (providerId) =>
          this.#recordNonAbortFailure(req.callerSource, providerId, req.signal),
      }).run();

      if (outcome.winner !== null) {
        return this.#buildSuccessResult(
          req,
          primary,
          outcome.winner,
          outcome.hedgedExtraChars,
          startedMs,
        );
      }

      const fallbackWinner = await this.#tryRemainingSequentially(
        eligible.slice(2),
        req,
        sessionLinked.controller.signal,
      );
      if (fallbackWinner !== null) {
        return this.#buildSuccessResult(
          req,
          primary,
          fallbackWinner,
          outcome.hedgedExtraChars,
          startedMs,
        );
      }

      if (req.signal?.aborted) {
        throw new TtsAbortedError();
      }
      throw new TtsUnavailableFallbackError();
    } finally {
      clearTimeout(timeoutHandle);
      sessionLinked.dispose();
    }
  }

  #buildSuccessResult(
    req: HedgedTtsRequest,
    primary: TtsProviderCandidate,
    winner: CandidateAttemptSuccess,
    hedgedExtraChars: number,
    startedMs: number,
  ): HedgedTtsResult {
    this.circuitBreaker.recordSuccess(req.callerSource, winner.candidate.providerId);
    const isFailover = winner.candidate.providerId !== primary.providerId;
    return {
      providerId: winner.candidate.providerId,
      modelId: winner.candidate.modelId,
      resolvedVoiceId: winner.candidate.resolvedVoiceId,
      gainDb: winner.candidate.gainDb,
      peakLimitDbtp: winner.candidate.peakLimitDbtp,
      audioBytes: normalizeAudioPayload(winner.response.audioBytes),
      contentType: winner.response.contentType,
      billedChars: req.billedChars,
      billedTokens: winner.response.billedTokens ?? 0,
      failoverFrom: isFailover ? primary.providerId : null,
      failoverFromModelId: isFailover ? primary.modelId : null,
      hedgedExtraChars,
      latencyMs: Math.max(0, Date.now() - startedMs),
    };
  }

  #recordNonAbortFailure(
    callerSource: PipelineCallerSource,
    providerId: string,
    callerSignal?: AbortSignal,
  ): void {
    if (!callerSignal?.aborted) {
      this.circuitBreaker.recordFailure(callerSource, providerId);
    }
  }

  async #tryRemainingSequentially(
    remaining: readonly TtsProviderCandidate[],
    req: HedgedTtsRequest,
    sessionSignal: AbortSignal,
  ): Promise<CandidateAttemptSuccess | null> {
    for (const candidate of remaining) {
      if (sessionSignal.aborted) {
        return null;
      }
      try {
        return await invokeCandidate(candidate, req, sessionSignal);
      } catch {
        this.#recordNonAbortFailure(req.callerSource, candidate.providerId, req.signal);
      }
    }
    return null;
  }
}
