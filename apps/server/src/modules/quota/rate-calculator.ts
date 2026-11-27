import type { CreditRatesConfig, TtsBillingMode, VendorPricingConfig } from "@pcr/config-schema";
import type { CacheDomain, CallerSource, CurrencyCode, MeteringStage } from "@pcr/contracts";

export type BillingChannel = "llm" | "tts";

export interface RawUsageMetrics {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cachedInputTokens?: number;
  readonly billedChars?: number;
  readonly billedTokens?: number;
  readonly audioDurationMs?: number;
}

export interface VendorCostInput {
  readonly channel: BillingChannel;
  readonly providerId: string;
  readonly modelId: string;
  readonly metrics: RawUsageMetrics;
  readonly vendorPricing: VendorPricingConfig;
}

export interface VendorCostCalculation {
  readonly costMicros: number;
  readonly currency: CurrencyCode;
  readonly billingMode: TtsBillingMode | "PER_1M_TOKENS";
}

export interface UserRateInput {
  readonly channel: BillingChannel;
  readonly providerId: string;
  readonly modelId: string;
  readonly failoverFrom?: string | null;
  readonly failoverFromModelId?: string | null;
  readonly metrics: RawUsageMetrics;
  readonly creditRates: CreditRatesConfig;
}

export interface CallBillingInput {
  readonly callerSource: CallerSource;
  readonly stage: MeteringStage;
  readonly channel: BillingChannel;
  readonly cacheDomain?: CacheDomain;
  readonly isSameAccountReplay?: boolean;
  readonly isOfficialSample?: boolean;
  readonly chargeSharedCacheHit: boolean;
  readonly providerId: string;
  readonly modelId: string;
  readonly failoverFrom?: string | null;
  readonly failoverFromModelId?: string | null;
  readonly metrics: RawUsageMetrics;
  readonly vendorPricing: VendorPricingConfig;
  readonly creditRates: CreditRatesConfig;
}

export interface CallBillingCalculation {
  readonly costMicros: number;
  readonly savedCostMicros: number;
  readonly currency: CurrencyCode;
  readonly deltaMc: number;
  readonly debitUserPool: boolean;
  readonly billingMode: TtsBillingMode | "PER_1M_TOKENS";
}

const ONE_MILLION_BIG = 1_000_000n;
const TEN_THOUSAND_BIG = 10_000n;
const SIXTY_THOUSAND_MS_BIG = 60_000n;
const ESTIMATED_AUDIO_TOKENS_PER_SEC_BIG = 50n;
const MS_PER_SEC_BIG = 1_000n;
const ESTIMATED_TOKENS_PER_CHAR_BIG = 2n;

export function estimateTtsBilledTokens(metrics: RawUsageMetrics): number {
  const explicitTokens = toNonNegBigInt(metrics.billedTokens);
  if (explicitTokens > 0n) {
    return Number(explicitTokens);
  }
  const durationMs = toNonNegBigInt(metrics.audioDurationMs);
  if (durationMs > 0n) {
    return ceilDivBigInt(durationMs * ESTIMATED_AUDIO_TOKENS_PER_SEC_BIG, MS_PER_SEC_BIG);
  }
  const chars = toNonNegBigInt(metrics.billedChars);
  if (chars > 0n) {
    return Number(chars * ESTIMATED_TOKENS_PER_CHAR_BIG);
  }
  return 0;
}

export function isUserBilledCallerSource(callerSource: CallerSource): boolean {
  return callerSource === "client_stream_plan" || callerSource === "client_stream_tts";
}

function toNonNegBigInt(value: number | undefined): bigint {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return 0n;
  }
  return BigInt(Math.round(value));
}

function ceilDivBigInt(numerator: bigint, denominator: bigint): number {
  if (numerator <= 0n) {
    return 0;
  }
  return Number((numerator + denominator - 1n) / denominator);
}

function computeLlmWeightedCost(
  metrics: RawUsageMetrics,
  inputRate: number,
  cachedInputRate: number,
  outputRate: number,
): number {
  const totalInput = toNonNegBigInt(metrics.inputTokens);
  const rawCached = toNonNegBigInt(metrics.cachedInputTokens);
  const cachedInput = rawCached > totalInput ? totalInput : rawCached;
  const uncachedInput = totalInput - cachedInput;
  const output = toNonNegBigInt(metrics.outputTokens);
  const numerator =
    uncachedInput * BigInt(inputRate) +
    cachedInput * BigInt(cachedInputRate) +
    output * BigInt(outputRate);
  return ceilDivBigInt(numerator, ONE_MILLION_BIG);
}

function computeTtsUnitCost(
  metrics: RawUsageMetrics,
  billingMode: TtsBillingMode,
  ratePerUnit: number,
): number {
  const rateBig = BigInt(ratePerUnit);
  if (billingMode === "PER_10K_CHARS") {
    return ceilDivBigInt(toNonNegBigInt(metrics.billedChars) * rateBig, TEN_THOUSAND_BIG);
  }
  if (billingMode === "PER_1M_TOKENS") {
    const effectiveTokens = BigInt(estimateTtsBilledTokens(metrics));
    return ceilDivBigInt(effectiveTokens * rateBig, ONE_MILLION_BIG);
  }
  return ceilDivBigInt(toNonNegBigInt(metrics.audioDurationMs) * rateBig, SIXTY_THOUSAND_MS_BIG);
}

function findLlmPricing(vendorPricing: VendorPricingConfig, providerId: string, modelId: string) {
  const exact = vendorPricing.llm_vendors.find(
    (entry) => entry.provider_id === providerId && entry.model_id === modelId,
  );
  if (exact !== undefined) {
    return exact;
  }
  const byProvider = vendorPricing.llm_vendors.find((entry) => entry.provider_id === providerId);
  if (byProvider !== undefined) {
    return byProvider;
  }
  throw new Error(`VENDOR_PRICING_NOT_FOUND: llm/${providerId}/${modelId}`);
}

function findTtsPricing(vendorPricing: VendorPricingConfig, providerId: string, modelId: string) {
  const exact = vendorPricing.tts_vendors.find(
    (entry) => entry.provider_id === providerId && entry.model_id === modelId,
  );
  if (exact !== undefined) {
    return exact;
  }
  const byProvider = vendorPricing.tts_vendors.find((entry) => entry.provider_id === providerId);
  if (byProvider !== undefined) {
    return byProvider;
  }
  throw new Error(`VENDOR_PRICING_NOT_FOUND: tts/${providerId}/${modelId}`);
}

export function calculateVendorCostMicros(input: VendorCostInput): VendorCostCalculation {
  if (input.channel === "llm") {
    const pricing = findLlmPricing(input.vendorPricing, input.providerId, input.modelId);
    const costMicros = computeLlmWeightedCost(
      input.metrics,
      pricing.input_micros_per_1m_tokens,
      pricing.cached_input_micros_per_1m_tokens,
      pricing.output_micros_per_1m_tokens,
    );
    return {
      costMicros,
      currency: pricing.currency,
      billingMode: "PER_1M_TOKENS",
    };
  }

  const pricing = findTtsPricing(input.vendorPricing, input.providerId, input.modelId);
  const costMicros = computeTtsUnitCost(
    input.metrics,
    pricing.billing_mode,
    pricing.unit_price_micros,
  );
  return {
    costMicros,
    currency: pricing.currency,
    billingMode: pricing.billing_mode,
  };
}

function findTextCreditRate(
  creditRates: CreditRatesConfig,
  providerId: string,
  modelId: string | null,
) {
  if (modelId !== null) {
    const exact = creditRates.text_rates.find(
      (entry) => entry.provider_id === providerId && entry.model_id === modelId,
    );
    if (exact !== undefined) {
      return exact;
    }
  }
  const byProvider = creditRates.text_rates.find((entry) => entry.provider_id === providerId);
  if (byProvider !== undefined) {
    return byProvider;
  }
  throw new Error(`CREDIT_RATE_NOT_FOUND: llm/${providerId}/${modelId ?? "*"}`);
}

function findTtsCreditRate(
  creditRates: CreditRatesConfig,
  providerId: string,
  modelId: string | null,
) {
  if (modelId !== null) {
    const exact = creditRates.tts_rates.find(
      (entry) => entry.provider_id === providerId && entry.model_id === modelId,
    );
    if (exact !== undefined) {
      return exact;
    }
  }
  const byProvider = creditRates.tts_rates.find((entry) => entry.provider_id === providerId);
  if (byProvider !== undefined) {
    return byProvider;
  }
  throw new Error(`CREDIT_RATE_NOT_FOUND: tts/${providerId}/${modelId ?? "*"}`);
}

function computeRawCreditMc(
  channel: BillingChannel,
  providerId: string,
  modelId: string | null,
  metrics: RawUsageMetrics,
  creditRates: CreditRatesConfig,
): number {
  if (channel === "llm") {
    const rate = findTextCreditRate(creditRates, providerId, modelId);
    return computeLlmWeightedCost(
      metrics,
      rate.input_mc_per_1m_tokens,
      rate.cached_input_mc_per_1m_tokens,
      rate.output_mc_per_1m_tokens,
    );
  }
  const rate = findTtsCreditRate(creditRates, providerId, modelId);
  return computeTtsUnitCost(metrics, rate.billing_mode, rate.rate_mc_per_unit);
}

function parseFailoverOrigin(
  failoverFrom: string,
  explicitModelId: string | null | undefined,
): { readonly providerId: string; readonly modelId: string | null } {
  if (explicitModelId !== undefined && explicitModelId !== null) {
    return { providerId: failoverFrom, modelId: explicitModelId };
  }
  const colonIdx = failoverFrom.indexOf(":");
  if (colonIdx > 0) {
    return {
      providerId: failoverFrom.slice(0, colonIdx),
      modelId: failoverFrom.slice(colonIdx + 1),
    };
  }
  return { providerId: failoverFrom, modelId: null };
}

export function calculateUserCreditDeltaMc(input: UserRateInput): number {
  const actualMc = computeRawCreditMc(
    input.channel,
    input.providerId,
    input.modelId,
    input.metrics,
    input.creditRates,
  );
  const failoverOrigin = input.failoverFrom;
  if (!failoverOrigin) {
    return actualMc;
  }
  const parsed = parseFailoverOrigin(failoverOrigin, input.failoverFromModelId);
  const primaryEquivalentMc = computeRawCreditMc(
    input.channel,
    parsed.providerId,
    parsed.modelId,
    input.metrics,
    input.creditRates,
  );
  return Math.min(actualMc, primaryEquivalentMc);
}

function shouldZeroUserDelta(input: CallBillingInput): boolean {
  if (input.isOfficialSample === true || input.stage === "replay_free") {
    return true;
  }
  if (input.stage !== "cache_hit") {
    return false;
  }
  if (input.isSameAccountReplay === true || input.channel === "llm") {
    return true;
  }
  const domain = input.cacheDomain ?? "PUBLIC";
  return domain !== "PUBLIC" || !input.chargeSharedCacheHit;
}

export function calculateCallBilling(input: CallBillingInput): CallBillingCalculation {
  const freshVendorCost = calculateVendorCostMicros({
    channel: input.channel,
    providerId: input.providerId,
    modelId: input.modelId,
    metrics: input.metrics,
    vendorPricing: input.vendorPricing,
  });

  const isCachedStage = input.stage === "cache_hit" || input.stage === "replay_free";
  const costMicros = isCachedStage ? 0 : freshVendorCost.costMicros;
  const savedCostMicros = isCachedStage ? freshVendorCost.costMicros : 0;

  if (!isUserBilledCallerSource(input.callerSource)) {
    return {
      costMicros,
      savedCostMicros,
      currency: freshVendorCost.currency,
      deltaMc: 0,
      debitUserPool: false,
      billingMode: freshVendorCost.billingMode,
    };
  }

  const deltaMc = shouldZeroUserDelta(input)
    ? 0
    : calculateUserCreditDeltaMc({
        channel: input.channel,
        providerId: input.providerId,
        modelId: input.modelId,
        failoverFrom: input.failoverFrom ?? null,
        failoverFromModelId: input.failoverFromModelId ?? null,
        metrics: input.metrics,
        creditRates: input.creditRates,
      });

  return {
    costMicros,
    savedCostMicros,
    currency: freshVendorCost.currency,
    deltaMc,
    debitUserPool: true,
    billingMode: freshVendorCost.billingMode,
  };
}
