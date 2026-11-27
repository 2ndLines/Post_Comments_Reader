import type {
  OrchestrateRequest,
  QuotaExhaustedHandoverEvent,
  SubscriptionTier,
  TargetLanguageCode,
} from "./contracts";
import type { RuntimeParams } from "./runtime-params";
import { computeUnitsMerkleRootHex, sha256HexSync } from "./sha256";

export interface BillingKeyInput {
  readonly userId: string;
  readonly postId: string;
  readonly unitsMerkleRootHex: string;
  readonly effectiveTargetLang: TargetLanguageCode;
  readonly prefsCanonicalHashHex: string;
}

export interface PlannedHandoverCandidate {
  readonly unitId: string;
  readonly utteranceKind: string;
  readonly textSha256: string;
  readonly synthesizedText: string;
}

export const PUBLIC_AUDIO_CACHE_KEY_VERSION = "pub_aud_v25";

export function computePublicAudioCacheKey(params: {
  readonly ttsCleanText: string;
  readonly targetLang: string;
  readonly providerId?: string;
  readonly providerVoiceId: string;
  readonly emotion: string;
  readonly regionWatermarkProfile: string;
}): string {
  const providerPrefix = params.providerId?.trim();
  const voiceIdentity =
    providerPrefix && providerPrefix.length > 0
      ? `${providerPrefix}:${params.providerVoiceId}`
      : params.providerVoiceId;
  const canonical = [
    PUBLIC_AUDIO_CACHE_KEY_VERSION,
    params.ttsCleanText,
    params.targetLang,
    voiceIdentity,
    params.emotion,
    params.regionWatermarkProfile,
  ].join("|");
  return `${PUBLIC_AUDIO_CACHE_KEY_VERSION}_${sha256HexSync(canonical)}`;
}

export function computeAccountScopeHash(userId: string): string {
  return sha256HexSync(`scope_v26||${userId}`);
}

export function computePrefsCanonicalHash(request: OrchestrateRequest): string {
  const canonicalPayload = JSON.stringify({
    director_prefs: request.director_prefs,
    per_post_override: request.language_prefs.per_post_override,
    passthrough_langs: [...request.language_prefs.passthrough_langs].sort(),
    video_chapter: request.video_chapter,
  });
  return sha256HexSync(canonicalPayload);
}

export function computeBillingReceiptKeyHex(request: {
  readonly userId: string;
  readonly orchestrateRequest: OrchestrateRequest;
  readonly effectiveTargetLang: TargetLanguageCode;
}): string {
  const unitsMerkleRootHex = computeUnitsMerkleRootHex(request.orchestrateRequest.units);
  const prefsCanonicalHashHex = computePrefsCanonicalHash(request.orchestrateRequest);
  return sha256HexSync(
    [
      request.userId,
      request.orchestrateRequest.post_id,
      unitsMerkleRootHex,
      request.effectiveTargetLang,
      prefsCanonicalHashHex,
    ].join("||"),
  );
}

export function resolveMonthlyQuotaMsForTier(
  tier: SubscriptionTier,
  params: RuntimeParams,
): number {
  switch (tier) {
    case "FREE":
      return params.commercial.q_free_standard_sec * 1000;
    case "PLUS":
      return params.commercial.q_plus_standard_sec * 1000;
    case "PRO":
      return params.commercial.q_pro_standard_sec * 1000;
  }
}

export function buildQuotaExhaustedHandoverEvent(
  completedUtteranceSeq: number,
  remainingDrafts: readonly PlannedHandoverCandidate[],
): QuotaExhaustedHandoverEvent {
  const handoverUnits: QuotaExhaustedHandoverEvent["handover_units"] = [];

  for (const draft of remainingDrafts) {
    if (draft.utteranceKind === "SAME_LANG_VERBATIM") {
      handoverUnits.push({
        unit_id: draft.unitId,
        utterance_kind: "SAME_LANG_VERBATIM",
        text_sha256: draft.textSha256,
        translated_tts_text: null,
      });
    } else if (draft.utteranceKind === "CROSS_LANG_TRANSLATED") {
      handoverUnits.push({
        unit_id: draft.unitId,
        utterance_kind: "CROSS_LANG_TRANSLATED",
        text_sha256: draft.textSha256,
        translated_tts_text: draft.synthesizedText,
      });
    }
  }

  return {
    event: "quota_exhausted_handover",
    completed_utterance_seq: completedUtteranceSeq,
    remaining_quota_ms: 0,
    handover_units: handoverUnits,
  };
}
