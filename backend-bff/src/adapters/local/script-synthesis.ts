import crypto from "node:crypto";
import { z } from "zod";
import { sniffAudioMimeType } from "../../domain/audio-format";
import {
  type BffError,
  type CacheDomain,
  CacheDomainSchema,
  EmotionTagSchema,
  type QuotaExhaustedHandoverEvent,
  type RegionCode,
  RegionCodeSchema,
  type Result,
  type SubscriptionTier,
  TargetLanguageSchema,
  UtteranceKindSchema,
  resolveEffectiveCacheDomain,
} from "../../domain/contracts";
import {
  type PlannedHandoverCandidate,
  buildQuotaExhaustedHandoverEvent,
  computeAccountScopeHash,
} from "../../domain/metering";
import type { RuntimeParams } from "../../domain/runtime-params";
import { bytesToHex, computeUnitSha256, sha256HexSync } from "../../domain/sha256";
import {
  type TtsBillingConfig,
  TtsBillingConfigSchema,
  type VendorRegionScope,
  VendorRegionScopeSchema,
  computeTtsSliceCost,
  resolveConcreteRegion,
  vendorRegionMatches,
} from "../../domain/tts-pricing";
import { sanitizeTtsInputText } from "../../domain/tts-sanitizer";
import type { VerifiedGatewayContext } from "../../pipeline/security-gate";
import type {
  DualDomainAudioCachePort,
  ObservabilityPort,
  QuotaLedgerPort,
  TtsProviderPort,
  TtsSynthesisChunk,
} from "../../ports";
import {
  type CloudTtsVendorConfig,
  HttpNeuralTtsAdapter,
  SessionTtsIntelligentRouter,
  resolveVendorVoiceId,
} from "../cloud/multi-vendor-tts";
import { computePublicAudioCacheKey } from "./dual-domain-cache";
import { DeterministicWavTtsProvider, MacOsSayTtsAdapter } from "./macos-say-tts";
import {
  type PersistentRoutingPolicyStore,
  type PersistentTtsVendorStore,
  TtsProtocolKindSchema,
} from "./persistent-tts-store";
import type { PersistentUserStore } from "./persistent-user-store";
import type {
  PersistentUserWorkspaceStore,
  SynthesizedAudioSliceInput,
} from "./persistent-user-workspace-store";

export const ScriptLineInputSchema = z.object({
  line_seq: z.number().int().min(1),
  utterance_id: z.string().min(1).max(128),
  chapter_id: z.string().max(128).optional(),
  chapter_title: z.string().max(200).optional(),
  utterance_kind: UtteranceKindSchema,
  unit_id: z.string().max(128).optional(),
  author_id: z.string().max(128).optional(),
  is_op: z.boolean().optional(),
  voice_slot: z.string().min(1).max(64),
  emotion: EmotionTagSchema,
  pause_before_ms: z.number().int().min(0).max(10_000),
  display_text: z.string().min(1).max(16_384),
  source_clean_text: z.string().max(32_768).optional(),
  text_sha256: z.string().max(128).optional(),
  editable_text: z.boolean().optional(),
});
export type ScriptLineInput = z.infer<typeof ScriptLineInputSchema>;

export const SynthesizeScriptRequestSchema = z.object({
  post_id: z.string().min(1).max(128),
  source_domain: z.string().min(1).max(255),
  client_cache_domain: CacheDomainSchema,
  target_lang: TargetLanguageSchema,
  tts_mode: z.enum(["auto_route", "vendor", "macos"]),
  vendor_id: z.string().max(128).optional(),
  voice_override: z.string().max(128).optional(),
  lines: z.array(ScriptLineInputSchema).min(1).max(500),
});

const DraftVendorInputSchema = z.object({
  region: VendorRegionScopeSchema.optional(),
  protocol: TtsProtocolKindSchema,
  base_url: z.string().trim().max(512).optional(),
  api_key: z.string().max(512).optional(),
  linked_llm_vendor_id: z.string().trim().max(128).nullable().optional(),
  app_id: z.string().trim().max(128).optional(),
  group_id: z.string().trim().max(128).optional(),
  model_id: z.string().trim().min(1).max(128),
  billing: TtsBillingConfigSchema.optional(),
  timeout_ms: z.number().int().min(500).max(120_000).optional(),
  voice_map: z.record(z.string()).optional(),
});

export const AuditionTtsRequestSchema = z.object({
  vendor_id: z.string().trim().max(128).optional(),
  mode: z.enum(["vendor", "draft", "macos"]).optional(),
  voice_id: z.string().trim().max(128).optional(),
  voice_slot: z.string().trim().max(64).optional(),
  target_lang: TargetLanguageSchema.optional(),
  emotion: EmotionTagSchema.optional(),
  text: z.string().min(1).max(4096).optional(),
  cache_domain: CacheDomainSchema.optional(),
  account_id: z.string().trim().max(128).optional(),
  draft_vendor: z.record(z.unknown()).optional(),
  draft: z.record(z.unknown()).optional(),
  region: VendorRegionScopeSchema.optional(),
  protocol: TtsProtocolKindSchema.optional(),
  base_url: z.string().trim().max(512).optional(),
  api_key: z.string().max(512).optional(),
  linked_llm_vendor_id: z.string().trim().max(128).nullable().optional(),
  app_id: z.string().trim().max(128).optional(),
  group_id: z.string().trim().max(128).optional(),
  model_id: z.string().trim().max(128).optional(),
  billing: TtsBillingConfigSchema.optional(),
});

interface ResolvedSynthesisExecutor {
  readonly providerId: string;
  readonly region: RegionCode;
  readonly billing: TtsBillingConfig | null;
  readonly secretToScrub: string;
  readonly resolveVoiceId: (params: {
    readonly targetLang: string;
    readonly voiceSlot: string;
    readonly explicitVoiceOverride?: string;
  }) => Promise<string>;
  readonly synthesizeOne: (params: {
    readonly ephemeralTaskId: string;
    readonly cleanText: string;
    readonly targetLang: string;
    readonly voiceSlot: string;
    readonly emotion: string;
    readonly explicitVoiceOverride?: string;
  }) => Promise<{ readonly chunk: TtsSynthesisChunk; readonly voiceUsed: string }>;
}

export interface ScriptSynthesisDeps {
  readonly runtimeParams: RuntimeParams;
  readonly quotaLedger: QuotaLedgerPort;
  readonly audioCache: DualDomainAudioCachePort;
  readonly observability: ObservabilityPort;
  readonly ttsVendorStore: PersistentTtsVendorStore;
  readonly routingPolicyStore: PersistentRoutingPolicyStore;
  readonly userStore: PersistentUserStore;
  readonly userWorkspaceStore?: PersistentUserWorkspaceStore;
  readonly nowEpochMs: () => number;
  readonly fetchImpl?: typeof fetch;
}

function resolveRegionWatermarkProfile(regionCode: RegionCode): string {
  return regionCode === "CN-Region" ? "CN-Region:watermark_v26" : "Global-Region:disclosure";
}

function encodeBytesBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function scrubSecretFromError(rawMessage: string, secret: string): string {
  const trimmed = secret.trim();
  if (trimmed.length < 4) {
    return rawMessage;
  }
  return rawMessage.split(trimmed).join("[REDACTED_KEY]");
}

async function derivePrivateSessionKeyBytes(
  regionCode: RegionCode,
  ephemeralTaskId: string,
): Promise<Uint8Array> {
  const ikm = crypto.randomBytes(32);
  const salt = crypto.randomBytes(16);
  const baseKey = await crypto.subtle.importKey("raw", ikm, "HKDF", false, ["deriveBits"]);
  const info = new TextEncoder().encode(`pcr-priv-key-v26|${regionCode}|${ephemeralTaskId}`);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt, info },
    baseKey,
    256,
  );
  return new Uint8Array(bits);
}

function isSingleVerbatimLineValid(line: ScriptLineInput): boolean {
  if (line.utterance_kind !== "SAME_LANG_VERBATIM") {
    return true;
  }
  if (
    line.source_clean_text !== undefined &&
    line.source_clean_text.length > 0 &&
    line.display_text !== line.source_clean_text
  ) {
    return false;
  }
  if (
    line.text_sha256 &&
    /^[0-9a-f]{64}$/.test(line.text_sha256) &&
    line.unit_id &&
    line.unit_id.length > 0 &&
    line.author_id &&
    line.author_id.length > 0
  ) {
    return computeUnitSha256(line.unit_id, line.author_id, line.display_text) === line.text_sha256;
  }
  return true;
}

function checkVerbatimLinesImmutability(
  lines: readonly ScriptLineInput[],
  traceId: string,
): Result<true, BffError> {
  for (const line of lines) {
    if (!isSingleVerbatimLineValid(line)) {
      return {
        ok: false,
        error: {
          status: 422,
          error_code: "VERBATIM_TEXT_IMMUTABLE",
          message: `SAME_LANG_VERBATIM line ${line.utterance_id} text must not be altered.`,
          trace_id: traceId,
        },
      };
    }
  }
  return { ok: true, value: true };
}

function normalizeRemainingHandoverCandidates(
  remainingLines: readonly ScriptLineInput[],
): PlannedHandoverCandidate[] {
  return remainingLines.map((rem) => {
    const validHex =
      rem.text_sha256 && /^[0-9a-f]{64}$/.test(rem.text_sha256)
        ? rem.text_sha256
        : computeUnitSha256(
            rem.unit_id ?? rem.utterance_id,
            rem.author_id || "author",
            rem.display_text,
          );
    return {
      unitId: rem.unit_id || rem.utterance_id,
      utteranceKind: rem.utterance_kind,
      textSha256: validHex,
      synthesizedText: rem.display_text,
    };
  });
}

function buildMacOsExecutor(region: RegionCode, voiceOverride?: string): ResolvedSynthesisExecutor {
  const adapter = new MacOsSayTtsAdapter(voiceOverride ? { voiceOverride } : {});
  return {
    providerId: adapter.providerName,
    region,
    billing: null,
    secretToScrub: "",
    resolveVoiceId: (p) =>
      adapter.resolveVoiceName(p.targetLang, p.voiceSlot, p.explicitVoiceOverride),
    synthesizeOne: async (p) => {
      const chunk = await adapter.synthesizeUtterance({
        ephemeralTaskId: p.ephemeralTaskId,
        text: p.cleanText,
        targetLang: p.targetLang,
        voiceSlot: p.voiceSlot,
        emotion: p.emotion,
        ...(p.explicitVoiceOverride ? { explicitVoiceId: p.explicitVoiceOverride } : {}),
      });
      return { chunk, voiceUsed: adapter.lastVoiceUsed };
    },
  };
}

function buildCloudVendorExecutor(
  cloudConfig: CloudTtsVendorConfig,
  billing: TtsBillingConfig | null,
  fetchImpl: typeof fetch,
  effectiveRegion?: RegionCode,
): ResolvedSynthesisExecutor {
  const adapter = new HttpNeuralTtsAdapter(cloudConfig, fetchImpl);
  const pickCloudVoice = (p: {
    readonly targetLang: string;
    readonly voiceSlot: string;
    readonly explicitVoiceOverride?: string;
  }): string => {
    const explicitVoice = p.explicitVoiceOverride?.trim() ?? "";
    return explicitVoice.length > 0
      ? explicitVoice
      : resolveVendorVoiceId(cloudConfig.voiceMap, p.voiceSlot, p.targetLang, cloudConfig.protocol);
  };
  return {
    providerId: cloudConfig.id,
    region: effectiveRegion ?? resolveConcreteRegion(cloudConfig.region),
    billing,
    secretToScrub: cloudConfig.apiKey,
    resolveVoiceId: async (p) => pickCloudVoice(p),
    synthesizeOne: async (p) => {
      const voiceUsed = pickCloudVoice(p);
      const chunk = await adapter.synthesizeUtterance({
        ephemeralTaskId: p.ephemeralTaskId,
        text: p.cleanText,
        targetLang: p.targetLang,
        voiceSlot: p.voiceSlot,
        emotion: p.emotion,
        explicitVoiceId: voiceUsed,
      });
      return { chunk, voiceUsed };
    },
  };
}

export class ScriptSynthesisService {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly deps: ScriptSynthesisDeps) {
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  public async handleAudition(
    rawBody: unknown,
    traceId: string,
  ): Promise<Result<Record<string, unknown>, BffError>> {
    const parsed = AuditionTtsRequestSchema.safeParse(rawBody);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          status: 400,
          error_code: "INVALID_AUDITION_PAYLOAD",
          message: parsed.error.issues.map((i) => i.message).join("; "),
          trace_id: traceId,
        },
      };
    }

    const input = parsed.data;
    const executorRes = await this.resolveAuditionExecutor(input, traceId);
    if (!executorRes.ok) {
      return executorRes;
    }

    const executor = executorRes.value;
    const targetLang = input.target_lang ?? "zh-CN";
    const emotion = input.emotion ?? "NEUTRAL";
    const voiceSlot = input.voice_slot ?? "HOST_PRIMARY";
    const rawText = input.text ?? "欢迎收听精选帖子与评论多角色朗读试听。";
    const cleanText = sanitizeTtsInputText(
      rawText,
      1200,
      this.deps.runtimeParams.synthesis.t_sil_max_ms,
    );
    const cacheDomain = input.cache_domain ?? "PUBLIC";
    const ephemeralTaskId = `tsk_aud_${bytesToHex(crypto.randomBytes(8))}`;
    const startMs = this.deps.nowEpochMs();

    try {
      const sliceOutcome = await this.executeSingleAuditionSlice({
        executor,
        cleanText,
        targetLang,
        voiceSlot,
        emotion,
        explicitVoiceOverride: input.voice_id,
        cacheDomain,
        ephemeralTaskId,
        accountId: input.account_id ?? "usr_test_bench",
      });
      const latencyMs = Math.max(1, this.deps.nowEpochMs() - startMs);
      return {
        ok: true,
        value: this.buildAuditionSuccessPayload({
          executor,
          sliceOutcome,
          cleanText,
          cacheDomain,
          latencyMs,
        }),
      };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      const safeMsg = scrubSecretFromError(rawMsg, executor.secretToScrub);
      return {
        ok: false,
        error: {
          status: 502,
          error_code: "TTS_AUDITION_FAILED",
          message: safeMsg,
          trace_id: traceId,
        },
      };
    }
  }

  private buildAuditionSuccessPayload(params: {
    readonly executor: ResolvedSynthesisExecutor;
    readonly sliceOutcome: {
      readonly chunk: TtsSynthesisChunk;
      readonly voiceUsed: string;
      readonly audioUrl: string;
      readonly cacheHit: boolean;
    };
    readonly cleanText: string;
    readonly cacheDomain: CacheDomain;
    readonly latencyMs: number;
  }): Record<string, unknown> {
    const usdRate = this.deps.routingPolicyStore.getPolicy().usd_to_cny_rate;
    const unitCost = computeTtsSliceCost({
      billing: params.executor.billing,
      charCount: params.cleanText.length,
      durationMs: params.sliceOutcome.chunk.durationMs,
      usdToCnyRate: usdRate,
    });
    return {
      ok: true,
      provider_used: params.executor.providerId,
      voice_used: params.sliceOutcome.voiceUsed,
      cache_domain: params.cacheDomain,
      cache_hit: params.sliceOutcome.cacheHit,
      audio_url: params.sliceOutcome.audioUrl,
      audio_base64: encodeBytesBase64(params.sliceOutcome.chunk.audioBytes),
      mime_type: sniffAudioMimeType(params.sliceOutcome.chunk.audioBytes),
      duration_ms: params.sliceOutcome.chunk.durationMs,
      tts_latency_ms: params.latencyMs,
      audio_sha256: params.sliceOutcome.chunk.audioSha256,
      cost_cny: params.sliceOutcome.cacheHit ? 0 : unitCost.costCny,
      saved_cost_cny: params.sliceOutcome.cacheHit ? unitCost.costCny : 0,
    };
  }

  private async resolvePublicSliceWithVoiceMeta(params: {
    readonly executor: ResolvedSynthesisExecutor;
    readonly cleanText: string;
    readonly targetLang: string;
    readonly voiceSlot: string;
    readonly emotion: string;
    readonly regionCode: RegionCode;
    readonly ephemeralTaskId: string;
    readonly explicitVoiceOverride: string | undefined;
  }): Promise<{
    readonly chunk: TtsSynthesisChunk;
    readonly voiceUsed: string;
    readonly audioUrl: string;
    readonly cacheHit: boolean;
  }> {
    const targetVoiceUsed = await params.executor.resolveVoiceId({
      targetLang: params.targetLang,
      voiceSlot: params.voiceSlot,
      ...(params.explicitVoiceOverride
        ? { explicitVoiceOverride: params.explicitVoiceOverride }
        : {}),
    });
    const cacheKey = computePublicAudioCacheKey({
      ttsCleanText: params.cleanText,
      targetLang: params.targetLang,
      providerId: params.executor.providerId,
      providerVoiceId: targetVoiceUsed,
      emotion: params.emotion,
      regionWatermarkProfile: resolveRegionWatermarkProfile(params.regionCode),
    });

    this.deps.observability.incrementCounter("public_cache_requests_total");
    let synthesizedVoice = targetVoiceUsed;
    const out = await this.deps.audioCache.getOrSynthesizePublicSlice(
      cacheKey,
      async () => {
        const fresh = await params.executor.synthesizeOne({
          ephemeralTaskId: params.ephemeralTaskId,
          cleanText: params.cleanText,
          targetLang: params.targetLang,
          voiceSlot: params.voiceSlot,
          emotion: params.emotion,
          explicitVoiceOverride: targetVoiceUsed,
        });
        synthesizedVoice = fresh.voiceUsed;
        return fresh.chunk;
      },
      { voiceUsed: targetVoiceUsed, providerUsed: params.executor.providerId },
    );

    if (out.cacheHit) {
      this.deps.observability.incrementCounter("public_cache_hits_total");
    }
    const persistedMeta = this.deps.audioCache.getPublicSliceMeta?.(cacheKey);
    const effectiveVoiceUsed = out.cacheHit
      ? (persistedMeta?.voiceUsed ?? targetVoiceUsed)
      : synthesizedVoice;

    return {
      chunk: out.chunk,
      voiceUsed: effectiveVoiceUsed,
      audioUrl: `/v2/streams/audio/public/${cacheKey}`,
      cacheHit: out.cacheHit,
    };
  }

  private async executeSingleAuditionSlice(params: {
    readonly executor: ResolvedSynthesisExecutor;
    readonly cleanText: string;
    readonly targetLang: string;
    readonly voiceSlot: string;
    readonly emotion: string;
    readonly explicitVoiceOverride: string | undefined;
    readonly cacheDomain: CacheDomain;
    readonly ephemeralTaskId: string;
    readonly accountId: string;
  }): Promise<{
    readonly chunk: TtsSynthesisChunk;
    readonly voiceUsed: string;
    readonly audioUrl: string;
    readonly cacheHit: boolean;
  }> {
    if (params.cacheDomain === "PUBLIC") {
      return this.resolvePublicSliceWithVoiceMeta({
        executor: params.executor,
        cleanText: params.cleanText,
        targetLang: params.targetLang,
        voiceSlot: params.voiceSlot,
        emotion: params.emotion,
        regionCode: params.executor.region,
        ephemeralTaskId: params.ephemeralTaskId,
        explicitVoiceOverride: params.explicitVoiceOverride,
      });
    }

    const fresh = await params.executor.synthesizeOne({
      ephemeralTaskId: params.ephemeralTaskId,
      cleanText: params.cleanText,
      targetLang: params.targetLang,
      voiceSlot: params.voiceSlot,
      emotion: params.emotion,
      ...(params.explicitVoiceOverride
        ? { explicitVoiceOverride: params.explicitVoiceOverride }
        : {}),
    });
    const derivedKeyBytes = await derivePrivateSessionKeyBytes(
      params.executor.region,
      params.ephemeralTaskId,
    );
    const stored = await this.deps.audioCache.putPrivateEphemeralSlice({
      ephemeralTaskId: params.ephemeralTaskId,
      utteranceId: "utt_audition_01",
      ownerScopeHash: computeAccountScopeHash(params.accountId),
      sessionDerivedKeyBytes: derivedKeyBytes,
      chunk: fresh.chunk,
      ttlSec: this.deps.runtimeParams.synthesis.t_priv_ttl_min * 60,
      nowEpochMs: this.deps.nowEpochMs(),
    });
    return {
      chunk: fresh.chunk,
      voiceUsed: fresh.voiceUsed,
      audioUrl: stored.streamUrlPath,
      cacheHit: false,
    };
  }

  private async resolveAuditionExecutor(
    input: z.infer<typeof AuditionTtsRequestSchema>,
    traceId: string,
  ): Promise<Result<ResolvedSynthesisExecutor, BffError>> {
    if (input.mode === "macos" || input.vendor_id === "macos") {
      return {
        ok: true,
        value: buildMacOsExecutor(
          resolveConcreteRegion(input.region ?? "Global-Region", "Global-Region"),
          input.voice_id,
        ),
      };
    }

    const draftSource = input.draft_vendor ?? input.draft ?? (input.protocol ? input : null);
    if (draftSource) {
      return this.resolveDraftAuditionExecutor(draftSource, traceId);
    }

    if (input.vendor_id) {
      const saved = this.deps.ttsVendorStore.getVendorRecord(input.vendor_id);
      if (!saved) {
        return {
          ok: false,
          error: {
            status: 404,
            error_code: "TTS_VENDOR_NOT_FOUND",
            message: `TTS vendor ${input.vendor_id} not found.`,
            trace_id: traceId,
          },
        };
      }
      const cloudRes = await this.deps.ttsVendorStore.toCloudConfigWithResolvedKey(saved, traceId);
      if (!cloudRes.ok) {
        return cloudRes;
      }
      return {
        ok: true,
        value: buildCloudVendorExecutor(cloudRes.value, saved.billing, this.fetchImpl),
      };
    }

    return {
      ok: false,
      error: {
        status: 400,
        error_code: "MISSING_AUDITION_TARGET",
        message: "Provide vendor_id, mode='macos', or draft_vendor configuration.",
        trace_id: traceId,
      },
    };
  }

  private async resolveDraftAuditionExecutor(
    rawDraft: unknown,
    traceId: string,
  ): Promise<Result<ResolvedSynthesisExecutor, BffError>> {
    const parsedDraft = DraftVendorInputSchema.safeParse(rawDraft);
    if (!parsedDraft.success) {
      return {
        ok: false,
        error: {
          status: 422,
          error_code: "INVALID_DRAFT_TTS_VENDOR",
          message: parsedDraft.error.issues.map((i) => i.message).join("; "),
          trace_id: traceId,
        },
      };
    }
    const draft = parsedDraft.data;
    const region = draft.region ?? "Global-Region";
    let apiKey = draft.api_key?.trim() ?? "";
    let baseUrl = draft.base_url?.trim() ?? "";

    if (apiKey.length === 0 && draft.linked_llm_vendor_id) {
      const linked = await this.deps.ttsVendorStore.resolveLinkedLlmCredentials(
        draft.linked_llm_vendor_id,
        region,
        traceId,
      );
      if (!linked.ok) {
        return linked;
      }
      apiKey = linked.value.apiKey;
      baseUrl = baseUrl || linked.value.baseUrl;
    }

    const cloudConfig = this.buildDraftCloudVendorConfig(draft, region, baseUrl, apiKey);
    return {
      ok: true,
      value: buildCloudVendorExecutor(cloudConfig, draft.billing ?? null, this.fetchImpl),
    };
  }

  private buildDraftCloudVendorConfig(
    draft: z.infer<typeof DraftVendorInputSchema>,
    region: VendorRegionScope,
    baseUrl: string,
    apiKey: string,
  ): CloudTtsVendorConfig {
    return {
      id: "draft-tts-vendor",
      displayName: "Draft TTS Vendor",
      region,
      protocol: draft.protocol,
      baseUrl,
      apiKey,
      ...(draft.app_id ? { appId: draft.app_id } : {}),
      ...(draft.group_id ? { groupId: draft.group_id } : {}),
      modelId: draft.model_id,
      enabled: true,
      priority: 1,
      voiceMap: draft.voice_map ?? {},
      timeoutMs: draft.timeout_ms ?? 15_000,
    };
  }

  public async handleSynthesizeScript(
    context: VerifiedGatewayContext,
    rawBodyText: string,
  ): Promise<Result<Record<string, unknown>, BffError>> {
    const parsedReq = this.parseSynthesizeScriptBody(rawBodyText, context.traceId);
    if (!parsedReq.ok) {
      return parsedReq;
    }
    const req = parsedReq.value;

    const verbatimCheck = checkVerbatimLinesImmutability(req.lines, context.traceId);
    if (!verbatimCheck.ok) {
      return verbatimCheck;
    }

    const storedUser = this.deps.userStore.getUserRecord(context.principal.userId);
    if (storedUser?.erased) {
      return {
        ok: false,
        error: {
          status: 401,
          error_code: "ACCOUNT_ERASED",
          message: "Account has been erased.",
          trace_id: context.traceId,
        },
      };
    }
    const effectiveTier: SubscriptionTier =
      storedUser?.subscription_tier ?? context.principal.subscriptionTier;

    const executorRes = await this.resolveScriptExecutor(
      req,
      context.regionCode,
      effectiveTier,
      context.traceId,
    );
    if (!executorRes.ok) {
      return executorRes;
    }

    const precheck = await this.deps.quotaLedger.precheckAndIncrementDaily(
      context.principal.userId,
      effectiveTier,
    );
    if (!precheck.allowed) {
      return {
        ok: false,
        error: {
          status: precheck.rejectCode === "DAILY_FUP_EXCEEDED" ? 429 : 402,
          error_code: precheck.rejectCode ?? "QUOTA_EXHAUSTED",
          message:
            precheck.rejectCode === "DAILY_FUP_EXCEEDED"
              ? "Daily Fair Use Policy limit exceeded."
              : "Monthly synthesis quota exhausted.",
          trace_id: context.traceId,
        },
      };
    }

    return this.runScriptSynthesisLoop(context, req, effectiveTier, executorRes.value);
  }

  private parseSynthesizeScriptBody(
    rawBodyText: string,
    traceId: string,
  ): Result<z.infer<typeof SynthesizeScriptRequestSchema>, BffError> {
    let rawJson: unknown;
    try {
      rawJson = JSON.parse(rawBodyText);
    } catch {
      return {
        ok: false,
        error: {
          status: 400,
          error_code: "INVALID_JSON_PAYLOAD",
          message: "Request body is not valid JSON.",
          trace_id: traceId,
        },
      };
    }
    const parsed = SynthesizeScriptRequestSchema.safeParse(rawJson);
    if (!parsed.success) {
      return {
        ok: false,
        error: {
          status: 400,
          error_code: "INVALID_SCRIPT_PAYLOAD",
          message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
          trace_id: traceId,
        },
      };
    }
    return { ok: true, value: parsed.data };
  }

  private async resolveScriptExecutor(
    req: z.infer<typeof SynthesizeScriptRequestSchema>,
    regionCode: RegionCode,
    tier: SubscriptionTier,
    traceId: string,
  ): Promise<Result<ResolvedSynthesisExecutor, BffError>> {
    if (req.tts_mode === "macos") {
      return { ok: true, value: buildMacOsExecutor(regionCode, req.voice_override) };
    }

    if (req.tts_mode === "vendor") {
      if (!req.vendor_id) {
        return {
          ok: false,
          error: {
            status: 400,
            error_code: "MISSING_VENDOR_ID",
            message: "vendor_id is required when tts_mode is 'vendor'.",
            trace_id: traceId,
          },
        };
      }
      const saved = this.deps.ttsVendorStore.getVendorRecord(req.vendor_id);
      if (!saved) {
        return {
          ok: false,
          error: {
            status: 404,
            error_code: "TTS_VENDOR_NOT_FOUND",
            message: `TTS vendor ${req.vendor_id} not found.`,
            trace_id: traceId,
          },
        };
      }
      if (
        !vendorRegionMatches(saved.region, regionCode, {
          vendorKey: saved.preset_vendor_key,
          protocol: saved.protocol,
          baseUrl: saved.base_url,
        })
      ) {
        return {
          ok: false,
          error: {
            status: 403,
            error_code: "REGION_ISOLATION_MISMATCH",
            message: `Vendor region ${saved.region} cannot serve ${regionCode} request.`,
            trace_id: traceId,
          },
        };
      }
      const cloudRes = await this.deps.ttsVendorStore.toCloudConfigWithResolvedKey(saved, traceId);
      if (!cloudRes.ok) {
        return cloudRes;
      }
      return {
        ok: true,
        value: buildCloudVendorExecutor(cloudRes.value, saved.billing, this.fetchImpl, regionCode),
      };
    }

    return {
      ok: true,
      value: await this.buildAutoRouteExecutor(
        regionCode,
        tier,
        req.target_lang,
        req.voice_override,
      ),
    };
  }

  private async buildAutoRouteExecutor(
    regionCode: RegionCode,
    tier: SubscriptionTier,
    targetLang: string,
    voiceOverride?: string,
  ): Promise<ResolvedSynthesisExecutor> {
    const policy = this.deps.routingPolicyStore.getPolicy();
    const cloudVendors = await this.deps.ttsVendorStore.buildRuntimeCloudVendors(regionCode);
    const router = new SessionTtsIntelligentRouter(cloudVendors, this.fetchImpl);
    const macAdapter = new MacOsSayTtsAdapter(voiceOverride ? { voiceOverride } : {});
    const fallbackProvider: TtsProviderPort = new DeterministicWavTtsProvider();

    const route = router.resolveRoute({
      deployRegion: regionCode,
      tier,
      targetLang,
      usdToCnyRate: policy.usd_to_cny_rate,
      ...(policy.free_tier_prefer_macos_offline ? { overrideOsProvider: macAdapter } : {}),
      fallbackProvider,
    });
    const matchedCloud = cloudVendors.find((v) => v.id === route.explanation.selectedProviderId);
    const matchedVendor = this.deps.ttsVendorStore.getVendorRecord(
      route.explanation.selectedProviderId,
    );
    if (matchedCloud) {
      return buildCloudVendorExecutor(
        matchedCloud,
        matchedVendor?.billing ?? null,
        this.fetchImpl,
        regionCode,
      );
    }
    if (route.primary === macAdapter) {
      return buildMacOsExecutor(regionCode, voiceOverride);
    }

    return {
      providerId: fallbackProvider.providerName,
      region: regionCode,
      billing: null,
      secretToScrub: "",
      resolveVoiceId: async (p) =>
        p.explicitVoiceOverride?.trim() || `pcm_${p.voiceSlot.toLowerCase()}`,
      synthesizeOne: async (p) => {
        const chunk = await fallbackProvider.synthesizeUtterance({
          ephemeralTaskId: p.ephemeralTaskId,
          text: p.cleanText,
          targetLang: p.targetLang,
          voiceSlot: p.voiceSlot,
          emotion: p.emotion,
        });
        const voiceUsed = p.explicitVoiceOverride?.trim() || `pcm_${p.voiceSlot.toLowerCase()}`;
        return { chunk, voiceUsed };
      },
    };
  }

  private persistSynthesizedWorkspaceIfEnabled(params: {
    readonly accountId: string;
    readonly req: z.infer<typeof SynthesizeScriptRequestSchema>;
    readonly cacheDomain: CacheDomain;
    readonly persistedSlices: readonly SynthesizedAudioSliceInput[];
  }): void {
    if (!this.deps.userWorkspaceStore || params.persistedSlices.length === 0) {
      return;
    }
    this.deps.userWorkspaceStore.recordSynthesizedPost({
      accountId: params.accountId,
      postId: params.req.post_id,
      sourceDomain: params.req.source_domain,
      cacheDomain: params.cacheDomain,
      lines: params.req.lines,
      slices: params.persistedSlices,
    });
  }

  private async runScriptSynthesisLoop(
    context: VerifiedGatewayContext,
    req: z.infer<typeof SynthesizeScriptRequestSchema>,
    effectiveTier: SubscriptionTier,
    executor: ResolvedSynthesisExecutor,
  ): Promise<Result<Record<string, unknown>, BffError>> {
    const policy = this.deps.routingPolicyStore.getPolicy();
    const effectiveCacheDomain = resolveEffectiveCacheDomain(
      req.client_cache_domain,
      req.source_domain,
      this.deps.routingPolicyStore.livePublicDomainsSet,
    );
    const ephemeralTaskId = `tsk_${bytesToHex(crypto.randomBytes(12))}`;
    const privateKeyBytes =
      effectiveCacheDomain === "PRIVATE"
        ? await derivePrivateSessionKeyBytes(context.regionCode, ephemeralTaskId)
        : new Uint8Array(0);

    const slices: Record<string, unknown>[] = [];
    const persistedSlices: SynthesizedAudioSliceInput[] = [];
    let handover: QuotaExhaustedHandoverEvent | null = null;
    let synthesizedCostCny = 0;
    let cacheSavedCostCny = 0;
    let cacheHitCount = 0;
    let billedDurationMs = 0;
    let latestRemainingQuotaMs = await this.deps.quotaLedger.getRemainingQuotaMs(
      context.principal.userId,
      effectiveTier,
    );

    try {
      for (let idx = 0; idx < req.lines.length; idx += 1) {
        const line = req.lines[idx];
        if (!line) {
          break;
        }
        const step = await this.synthesizeAndMeterScriptLine({
          context,
          req,
          line,
          executor,
          effectiveCacheDomain,
          ephemeralTaskId,
          privateKeyBytes,
          usdToCnyRate: policy.usd_to_cny_rate,
        });

        slices.push(step.sliceRecord);
        persistedSlices.push(step.persistedSlice);
        synthesizedCostCny += step.costCny;
        cacheSavedCostCny += step.savedCostCny;
        if (step.cacheHit) {
          cacheHitCount += 1;
        }
        billedDurationMs += step.durationMs;
        latestRemainingQuotaMs = step.remainingQuotaMs;

        if (latestRemainingQuotaMs <= 0 && idx + 1 < req.lines.length) {
          handover = buildQuotaExhaustedHandoverEvent(
            line.line_seq,
            normalizeRemainingHandoverCandidates(req.lines.slice(idx + 1)),
          );
          break;
        }
      }
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        error: {
          status: 502,
          error_code: "TTS_SYNTHESIS_FAILED",
          message: scrubSecretFromError(rawMsg, executor.secretToScrub),
          trace_id: context.traceId,
        },
      };
    }

    this.persistSynthesizedWorkspaceIfEnabled({
      accountId: context.principal.userId,
      req,
      cacheDomain: effectiveCacheDomain,
      persistedSlices,
    });

    return {
      ok: true,
      value: {
        ephemeral_task_id: ephemeralTaskId,
        effective_cache_domain: effectiveCacheDomain,
        slices,
        handover,
        billing_summary: {
          currency_display: "CNY",
          usd_to_cny_rate: policy.usd_to_cny_rate,
          synthesized_cost_cny: Number(synthesizedCostCny.toFixed(6)),
          cache_saved_cost_cny: Number(cacheSavedCostCny.toFixed(6)),
          cache_hit_count: cacheHitCount,
          total_slices: slices.length,
          billed_duration_ms: billedDurationMs,
          remaining_quota_ms: latestRemainingQuotaMs,
        },
      },
    };
  }

  private async synthesizeAndMeterScriptLine(params: {
    readonly context: VerifiedGatewayContext;
    readonly req: z.infer<typeof SynthesizeScriptRequestSchema>;
    readonly line: ScriptLineInput;
    readonly executor: ResolvedSynthesisExecutor;
    readonly effectiveCacheDomain: CacheDomain;
    readonly ephemeralTaskId: string;
    readonly privateKeyBytes: Uint8Array;
    readonly usdToCnyRate: number;
  }): Promise<{
    readonly sliceRecord: Record<string, unknown>;
    readonly persistedSlice: SynthesizedAudioSliceInput;
    readonly cacheHit: boolean;
    readonly costCny: number;
    readonly savedCostCny: number;
    readonly durationMs: number;
    readonly remainingQuotaMs: number;
  }> {
    const cleanText = sanitizeTtsInputText(
      params.line.display_text,
      params.line.utterance_kind === "HOST_TRANSITION" ? 300 : 1200,
      this.deps.runtimeParams.synthesis.t_sil_max_ms,
    );
    const stepStartMs = this.deps.nowEpochMs();
    const audioRes = await this.obtainScriptLineSlice({
      context: params.context,
      req: params.req,
      line: params.line,
      cleanText,
      executor: params.executor,
      effectiveCacheDomain: params.effectiveCacheDomain,
      ephemeralTaskId: params.ephemeralTaskId,
      privateKeyBytes: params.privateKeyBytes,
    });
    const ttsLatencyMs = Math.max(1, this.deps.nowEpochMs() - stepStartMs);

    const fullCost = computeTtsSliceCost({
      billing: params.executor.billing,
      charCount: cleanText.length,
      durationMs: audioRes.chunk.durationMs,
      usdToCnyRate: params.usdToCnyRate,
    });
    const costCny = audioRes.cacheHit ? 0 : fullCost.costCny;
    const savedCostCny = audioRes.cacheHit ? fullCost.costCny : 0;

    const deduction = await this.deps.quotaLedger.deductSynthesizedDurationMs(
      params.context.principal.userId,
      audioRes.chunk.durationMs,
    );

    return {
      sliceRecord: {
        line_seq: params.line.line_seq,
        utterance_id: params.line.utterance_id,
        chapter_title: params.line.chapter_title ?? "",
        utterance_kind: params.line.utterance_kind,
        voice_slot: params.line.voice_slot,
        voice_used: audioRes.voiceUsed,
        provider_used: params.executor.providerId,
        emotion: params.line.emotion,
        pause_before_ms: params.line.pause_before_ms,
        display_text: params.line.display_text,
        audio_url: audioRes.audioUrl,
        duration_ms: audioRes.chunk.durationMs,
        tts_latency_ms: ttsLatencyMs,
        audio_sha256: audioRes.chunk.audioSha256,
        cache_hit: audioRes.cacheHit,
        cost_cny: costCny,
        saved_cost_cny: savedCostCny,
      },
      persistedSlice: {
        line_seq: params.line.line_seq,
        utterance_id: params.line.utterance_id,
        voice_slot: params.line.voice_slot,
        voice_used: audioRes.voiceUsed,
        provider_used: params.executor.providerId,
        mime_type: sniffAudioMimeType(audioRes.chunk.audioBytes),
        duration_ms: audioRes.chunk.durationMs,
        audio_bytes: audioRes.chunk.audioBytes,
        cache_hit: audioRes.cacheHit,
        cost_cny: costCny,
      },
      cacheHit: audioRes.cacheHit,
      costCny,
      savedCostCny,
      durationMs: audioRes.chunk.durationMs,
      remainingQuotaMs: deduction.remainingQuotaMs,
    };
  }

  private async obtainScriptLineSlice(params: {
    readonly context: VerifiedGatewayContext;
    readonly req: z.infer<typeof SynthesizeScriptRequestSchema>;
    readonly line: ScriptLineInput;
    readonly cleanText: string;
    readonly executor: ResolvedSynthesisExecutor;
    readonly effectiveCacheDomain: CacheDomain;
    readonly ephemeralTaskId: string;
    readonly privateKeyBytes: Uint8Array;
  }): Promise<{
    readonly chunk: TtsSynthesisChunk;
    readonly voiceUsed: string;
    readonly audioUrl: string;
    readonly cacheHit: boolean;
  }> {
    if (params.effectiveCacheDomain === "PUBLIC") {
      return this.resolvePublicSliceWithVoiceMeta({
        executor: params.executor,
        cleanText: params.cleanText,
        targetLang: params.req.target_lang,
        voiceSlot: params.line.voice_slot,
        emotion: params.line.emotion,
        regionCode: params.context.regionCode,
        ephemeralTaskId: params.ephemeralTaskId,
        explicitVoiceOverride: params.req.voice_override,
      });
    }

    const fresh = await params.executor.synthesizeOne({
      ephemeralTaskId: params.ephemeralTaskId,
      cleanText: params.cleanText,
      targetLang: params.req.target_lang,
      voiceSlot: params.line.voice_slot,
      emotion: params.line.emotion,
      ...(params.req.voice_override ? { explicitVoiceOverride: params.req.voice_override } : {}),
    });
    const stored = await this.deps.audioCache.putPrivateEphemeralSlice({
      ephemeralTaskId: params.ephemeralTaskId,
      utteranceId: params.line.utterance_id,
      ownerScopeHash: params.context.principal.accountScopeHash,
      sessionDerivedKeyBytes: params.privateKeyBytes,
      chunk: fresh.chunk,
      ttlSec: this.deps.runtimeParams.synthesis.t_priv_ttl_min * 60,
      nowEpochMs: this.deps.nowEpochMs(),
    });
    return {
      chunk: fresh.chunk,
      voiceUsed: fresh.voiceUsed,
      audioUrl: stored.streamUrlPath,
      cacheHit: false,
    };
  }
}
