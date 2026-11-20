import type {
  CacheDomain,
  OrchestrateRequest,
  RegionCode,
  SubscriptionTier,
} from "../domain/contracts";

export interface AuthenticatedPrincipal {
  readonly userId: string;
  readonly homeRegion: RegionCode;
  readonly subscriptionTier: SubscriptionTier;
}

export interface QuotaCheckOutcome {
  readonly allowed: boolean;
  readonly remainingQuotaMs: number;
  readonly dailyRemainingCalls: number;
  readonly rejectCode?: "QUOTA_EXHAUSTED" | "DAILY_FUP_EXCEEDED";
}

export interface QuotaLedgerPort {
  precheckAndIncrementDaily(userId: string, tier: SubscriptionTier): Promise<QuotaCheckOutcome>;
  deductSynthesizedDurationMs(
    userId: string,
    billedDurationMs: number,
  ): Promise<{ remainingQuotaMs: number }>;
}

export interface TtsSynthesisChunk {
  readonly audioBytes: Uint8Array;
  readonly durationMs: number;
  readonly audioSha256: string;
}

export interface TtsProviderPort {
  synthesizeUtterance(params: {
    readonly ephemeralTaskId: string;
    readonly text: string;
    readonly targetLang: string;
    readonly voiceSlot: string;
    readonly emotion: string;
  }): Promise<TtsSynthesisChunk>;
}

export interface DualDomainAudioCachePort {
  getPublicSlice(cacheKey: string): Promise<TtsSynthesisChunk | null>;
  putPublicSlice(cacheKey: string, chunk: TtsSynthesisChunk): Promise<void>;
  putPrivateEphemeralSlice(params: {
    readonly ephemeralTaskId: string;
    readonly utteranceId: string;
    readonly sessionDerivedKeyBytes: Uint8Array;
    readonly chunk: TtsSynthesisChunk;
    readonly ttlSec: number;
  }): Promise<string>;
  shredPrivateSessionSlices(ephemeralTaskId: string): Promise<void>;
}

export interface AnonymousOrchestratorPort {
  planAndVerify(params: {
    readonly ephemeralTaskId: string;
    readonly regionCode: RegionCode;
    readonly request: OrchestrateRequest;
  }): AsyncIterable<{
    readonly utteranceSeq: number;
    readonly chapterId: string;
    readonly utteranceKind: string;
    readonly unitId: string;
    readonly textSha256: string;
    readonly synthesizedText: string;
  }>;
}
