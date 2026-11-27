export type { DocumentStorePort, DocumentStoreRecord } from "./document-store";
export type {
  StandardLlmAttempt,
  StandardLlmCompletionRequest,
  StandardLlmCompletionResponse,
  StandardLlmGatewayPort,
  StandardLlmMessage,
  StandardLlmMessageRole,
  StandardLlmResponseFormat,
  StandardLlmRoleSlot,
  StandardLlmUsage,
} from "./llm-gateway";
export type {
  EmailVerificationProviderId,
  RegionalVerificationProviderSnapshot,
  SmsVerificationProviderId,
  VerificationChannel,
  VerificationDeliveryRouterPort,
  VerificationDispatchReceipt,
  VerificationDispatchRequest,
  VerificationProviderId,
  VerificationProviderPort,
} from "./verification-delivery";

import type {
  BffError,
  CacheDomain,
  EmotionTag,
  OrchestrateRequest,
  QuotaExhaustedHandoverEvent,
  RegionCode,
  Result,
  StreamEventUnion,
  SubscriptionTier,
  TargetLanguageCode,
  UtteranceKind,
} from "../domain/contracts";

export interface AuthenticatedPrincipal {
  readonly userId: string;
  readonly accountScopeHash: string;
  readonly homeRegion: RegionCode;
  readonly subscriptionTier: SubscriptionTier;
}

export interface AuthTokenPort {
  verifyBearerToken(
    authorizationHeader: string | undefined,
    expectedRegion: RegionCode,
    traceId: string,
    nowEpochMs: number,
    mismatchErrorCode?: string,
  ): Promise<Result<AuthenticatedPrincipal, BffError>>;
}

export interface DeviceAttestPort {
  verifyAttestation(
    attestHeader: string | undefined,
    traceId: string,
  ): Promise<Result<true, BffError>>;
}

export interface PayloadHmacPort {
  verifyPayloadHmac(params: {
    readonly method: string;
    readonly path: string;
    readonly regionCode: RegionCode;
    readonly timestampSecHeader: string | undefined;
    readonly nonceHeader: string | undefined;
    readonly hmacHeader: string | undefined;
    readonly rawBodyText: string;
    readonly traceId: string;
  }): Promise<Result<{ readonly timestampSec: number; readonly nonce: string }, BffError>>;
}

export interface ReplayNoncePort {
  consumeNonceOnce(params: {
    readonly regionCode: RegionCode;
    readonly nonce: string;
    readonly timestampSec: number;
    readonly nowEpochMs: number;
    readonly windowSec: number;
    readonly traceId: string;
  }): Promise<Result<true, BffError>>;
}

export interface QuotaCheckOutcome {
  readonly allowed: boolean;
  readonly remainingQuotaMs: number;
  readonly dailyRemainingCalls: number;
  readonly rejectCode?: "QUOTA_EXHAUSTED" | "DAILY_FUP_EXCEEDED";
}

export interface BillingReceiptRecord {
  readonly billingReceiptKey: string;
  readonly userId: string;
  readonly cacheDomain: CacheDomain;
  readonly ephemeralTaskId: string;
  readonly publicCacheKeys: readonly string[];
  readonly utteranceIds: readonly string[];
  readonly cachedEvents: readonly StreamEventUnion[];
  readonly createdAtEpochMs: number;
}

export interface QuotaLedgerPort {
  precheckAndIncrementDaily(userId: string, tier: SubscriptionTier): Promise<QuotaCheckOutcome>;
  deductSynthesizedDurationMs(
    userId: string,
    billedDurationMs: number,
  ): Promise<{ remainingQuotaMs: number }>;
  getRemainingQuotaMs(userId: string, tier: SubscriptionTier): Promise<number>;
  getBillingReceipt(billingReceiptKey: string): Promise<BillingReceiptRecord | null>;
  saveBillingReceipt(record: BillingReceiptRecord): Promise<void>;
  eraseUserLedger(userId: string): Promise<number>;
  isAccountErased?(userId: string): boolean;
  getAccountUsageSnapshot?(
    userId: string,
    tier: SubscriptionTier,
  ): {
    readonly remainingQuotaMs: number;
    readonly dailyCallsUsed: number;
    readonly dailyLimit: number;
  };
}

export interface TtsSynthesisChunk {
  readonly audioBytes: Uint8Array;
  readonly durationMs: number;
  readonly audioSha256: string;
}

export interface TtsProviderPort {
  readonly providerName: string;
  resolveVoiceId?(params: {
    readonly targetLang: string;
    readonly voiceSlot: string;
  }): Promise<string> | string;
  synthesizeUtterance(params: {
    readonly ephemeralTaskId: string;
    readonly text: string;
    readonly targetLang: string;
    readonly voiceSlot: string;
    readonly emotion: string;
    readonly signal?: AbortSignal;
  }): Promise<TtsSynthesisChunk>;
}

export interface PrivateSliceAccessParams {
  readonly ephemeralTaskId: string;
  readonly utteranceId: string;
  readonly requesterScopeHash: string;
  readonly signatureHex: string;
  readonly expiresAtEpochSec: number;
  readonly nowEpochMs: number;
}

export interface PublicSliceOriginMeta {
  readonly voiceUsed?: string;
  readonly providerUsed?: string;
}

export interface DualDomainAudioCachePort {
  getPublicSlice(cacheKey: string): Promise<TtsSynthesisChunk | null>;
  hasPublicSlice(cacheKey: string): Promise<boolean>;
  putPublicSlice(
    cacheKey: string,
    chunk: TtsSynthesisChunk,
    meta?: PublicSliceOriginMeta,
  ): Promise<void>;
  getOrSynthesizePublicSlice(
    cacheKey: string,
    synthesizeFn: () => Promise<TtsSynthesisChunk>,
    meta?: PublicSliceOriginMeta,
  ): Promise<{ readonly chunk: TtsSynthesisChunk; readonly cacheHit: boolean }>;
  getPublicSliceMeta?(cacheKey: string): PublicSliceOriginMeta | null;
  enqueuePublicArchiveSlowTrack(params: {
    readonly cacheKey: string;
    readonly chunk: TtsSynthesisChunk;
    readonly targetLoudnessLufs: number;
    readonly maxTruePeakDbtp: number;
  }): Promise<void>;
  putPrivateEphemeralSlice(params: {
    readonly ephemeralTaskId: string;
    readonly utteranceId: string;
    readonly ownerScopeHash: string;
    readonly sessionDerivedKeyBytes: Uint8Array;
    readonly chunk: TtsSynthesisChunk;
    readonly ttlSec: number;
    readonly nowEpochMs: number;
  }): Promise<{ readonly streamUrlPath: string; readonly expiresAtEpochSec: number }>;
  getPrivateEphemeralSlice(
    params: PrivateSliceAccessParams,
  ): Promise<Result<TtsSynthesisChunk, "PRIVATE_CACHE_FORBIDDEN" | "PRIVATE_SLICE_GONE">>;
  hasAlivePrivateSessionSlices(
    ephemeralTaskId: string,
    utteranceIds: readonly string[],
    nowEpochMs: number,
  ): Promise<boolean>;
  shredPrivateSessionSlices(ephemeralTaskId: string): Promise<number>;
  eraseAllPrivateSlicesForAccount(ownerScopeHash: string): Promise<number>;
}

export interface VerifiedDraftUtterance {
  readonly utteranceSeq: number;
  readonly chapterId: string;
  readonly chapterTitle: string;
  readonly utteranceKind: UtteranceKind;
  readonly unitId: string;
  readonly authorId: string;
  readonly isAnonymous: boolean;
  readonly isOp: boolean;
  readonly parentAuthorEntityId: string | null;
  readonly emotion: EmotionTag;
  readonly pauseBeforeMs: number;
  readonly textSha256: string;
  readonly synthesizedText: string;
}

export interface OrchestratorSessionPlan {
  readonly detectedSourceLang: string;
  readonly effectiveTargetLang: TargetLanguageCode;
  readonly needTranslation: boolean;
  readonly overrideRejectedReason: "SOURCE_LANG_TIER3_UNSUPPORTED_FOR_AUDIO" | null;
  readonly abortedReason?: string | null;
  readonly suppressEmotionsToNeutral?: boolean;
  readonly utterances: readonly VerifiedDraftUtterance[];
}

export interface OrchestratorSessionMeta {
  readonly detectedSourceLang: string;
  readonly effectiveTargetLang: TargetLanguageCode;
  readonly needTranslation: boolean;
  readonly overrideRejectedReason: "SOURCE_LANG_TIER3_UNSUPPORTED_FOR_AUDIO" | null;
  readonly suppressEmotionsToNeutral?: boolean;
}

export type OrchestratorStreamEventChunk =
  | { readonly kind: "session_meta"; readonly meta: OrchestratorSessionMeta }
  | { readonly kind: "post_aborted"; readonly reason: string }
  | { readonly kind: "verified_draft"; readonly draft: VerifiedDraftUtterance }
  | { readonly kind: "plan_completed" };

export interface AnonymousOrchestratorPort {
  planAndVerify(params: {
    readonly ephemeralTaskId: string;
    readonly regionCode: RegionCode;
    readonly request: OrchestrateRequest;
  }): Promise<OrchestratorSessionPlan>;
  streamPlanAndVerify?(params: {
    readonly ephemeralTaskId: string;
    readonly regionCode: RegionCode;
    readonly request: OrchestrateRequest;
  }): AsyncIterable<OrchestratorStreamEventChunk>;
}

export interface PlannedVoiceUtterance {
  readonly utteranceSeq: number;
  readonly utteranceId: string;
  readonly chapterId: string;
  readonly chapterTitle: string;
  readonly utteranceKind: UtteranceKind;
  readonly unitId: string;
  readonly voiceSlot: string;
  readonly emotion: EmotionTag;
  readonly pauseBeforeMs: number;
  readonly textSha256: string;
  readonly synthesizedText: string;
}

export interface ResumeSessionRecord {
  readonly ephemeralTaskId: string;
  readonly ownerScopeHash: string;
  readonly regionCode: RegionCode;
  readonly cacheDomain: CacheDomain;
  readonly expiresAtEpochMs: number;
  readonly sessionEvents: readonly {
    readonly afterUtteranceSeq: number;
    readonly event: StreamEventUnion;
  }[];
  readonly completed: boolean;
  readonly cloud_synthesis_terminal?: boolean;
  readonly handover_event?: QuotaExhaustedHandoverEvent | null;
  readonly effectiveTargetLang?: TargetLanguageCode;
  readonly needTranslation?: boolean;
  readonly openChapterId?: string | null;
  readonly chapterIndex?: number;
  readonly billedDurationMsSoFar?: number;
  readonly pendingItems?: readonly PlannedVoiceUtterance[];
  readonly sessionDerivedKeyBytes?: Uint8Array;
}

export interface ResumeSessionPort {
  saveSession(record: ResumeSessionRecord): Promise<void>;
  getSessionForResume(
    ephemeralTaskId: string,
    requesterScopeHash: string,
    nowEpochMs: number,
  ): Promise<Result<ResumeSessionRecord, "PRIVATE_CACHE_FORBIDDEN" | "RESUME_SESSION_EXPIRED">>;
  deleteSession(ephemeralTaskId: string): Promise<boolean>;
  eraseSessionsForAccount(ownerScopeHash: string): Promise<number>;
}

export type ObservabilityCounterName =
  | "private_cache_cross_access_total"
  | "zdr_real_uid_leak_total"
  | "adjacent_speaker_voice_collision_total"
  | "public_cache_hits_total"
  | "public_cache_requests_total"
  | "hedged_failover_switches_total"
  | "tts_requests_total"
  | "gdpr_erasures_total"
  | "offline_fallback_vouchers_total";

export type ObservabilityHistogramName =
  | "ttfa_same_lang_cold_ms"
  | "ttfa_cross_lang_cold_ms"
  | "ttfa_cache_hit_ms"
  | "hedged_failover_switch_ms";

export interface StructuredAuditLogEntry {
  readonly timestamp_ms: number;
  readonly trace_id: string;
  readonly region_code: RegionCode;
  readonly ephemeral_task_id: string | null;
  readonly event_type: string;
  readonly status_code: number;
  readonly detected_source_lang?: string;
  readonly effective_target_lang?: string;
  readonly effective_cache_domain?: CacheDomain;
  readonly latency_ms?: number;
  readonly error_code?: string;
}

export interface ObservabilityPort {
  incrementCounter(name: ObservabilityCounterName, delta?: number): void;
  recordHistogram(name: ObservabilityHistogramName, valueMs: number): void;
  setGauge(name: "pal_public_cache_hit_ratio" | "pal_hedged_failover_rate", value: number): void;
  emitLog(entry: StructuredAuditLogEntry): void;
}
