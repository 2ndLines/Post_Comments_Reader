import type { DailyComputeRollupRow } from "../ports/index.ts";
import type { ComputeCostReportResponse, LlmPipelineStage, ProviderRateCard } from "./contracts.ts";

const ORDERED_LLM_STAGES: readonly LlmPipelineStage[] = [
  "POST_SUMMARY",
  "COMMENT_SELECTION_AND_TRANSITION",
  "CROSS_LANG_TRANSLATION",
  "SANITY_POLARITY_CHECK",
];

const FALLBACK_CHARS_PER_STANDARD_SEC = 4.5;

function roundCurrency(value: number): number {
  return Math.round(value * 10_000) / 10_000;
}

function roundPct(value: number): number {
  return Math.round(value * 100) / 100;
}

function toDayEndEpochMs(statDate: string): number {
  const parsedMs = Date.parse(`${statDate}T23:59:59.999Z`);
  return Number.isNaN(parsedMs) ? 0 : parsedMs;
}

function selectEffectiveRateCard(
  cards: readonly ProviderRateCard[],
  statEndEpochMs: number,
): ProviderRateCard | undefined {
  const sortedDesc = [...cards].sort(
    (left, right) => right.effective_from_epoch_ms - left.effective_from_epoch_ms,
  );
  const matched = sortedDesc.find((card) => card.effective_from_epoch_ms <= statEndEpochMs);
  return matched ?? sortedDesc[sortedDesc.length - 1];
}

function resolveLlmRateCard(
  rateCards: readonly ProviderRateCard[],
  statEndEpochMs: number,
): ProviderRateCard | undefined {
  const llmCards = rateCards.filter((card) => card.provider_kind === "LLM");
  return selectEffectiveRateCard(llmCards, statEndEpochMs);
}

function resolveTtsRateCard(
  rateCards: readonly ProviderRateCard[],
  providerName: string,
  statEndEpochMs: number,
): ProviderRateCard | undefined {
  const exactTtsCards = rateCards.filter(
    (card) => card.provider_kind === "TTS" && card.provider_name === providerName,
  );
  if (exactTtsCards.length > 0) {
    return selectEffectiveRateCard(exactTtsCards, statEndEpochMs);
  }
  const anyTtsCards = rateCards.filter((card) => card.provider_kind === "TTS");
  return selectEffectiveRateCard(anyTtsCards, statEndEpochMs);
}

interface RollupAccumulator {
  inputTokensTotal: number;
  outputTokensTotal: number;
  ttsPrimaryCharsTotal: number;
  ttsHedgedExtraCharsTotal: number;
  synthesizedStandardSecTotal: number;
  publicCacheSavedSecTotal: number;
  llmSpendCost: number;
  ttsPrimarySpendCost: number;
  ttsHedgedExtraSpendCost: number;
  cacheSavedCost: number;
  stageTokens: Map<LlmPipelineStage, { inputTokens: number; outputTokens: number }>;
}

function createInitialAccumulator(): RollupAccumulator {
  const stageTokens = new Map<LlmPipelineStage, { inputTokens: number; outputTokens: number }>();
  for (const stage of ORDERED_LLM_STAGES) {
    stageTokens.set(stage, { inputTokens: 0, outputTokens: 0 });
  }
  return {
    inputTokensTotal: 0,
    outputTokensTotal: 0,
    ttsPrimaryCharsTotal: 0,
    ttsHedgedExtraCharsTotal: 0,
    synthesizedStandardSecTotal: 0,
    publicCacheSavedSecTotal: 0,
    llmSpendCost: 0,
    ttsPrimarySpendCost: 0,
    ttsHedgedExtraSpendCost: 0,
    cacheSavedCost: 0,
    stageTokens,
  };
}

function accumulateRollupRow(
  acc: RollupAccumulator,
  row: DailyComputeRollupRow,
  rateCards: readonly ProviderRateCard[],
): void {
  const statEndEpochMs = toDayEndEpochMs(row.stat_date);
  const llmCard = resolveLlmRateCard(rateCards, statEndEpochMs);
  const ttsCard = resolveTtsRateCard(rateCards, row.tts_provider_name, statEndEpochMs);

  acc.inputTokensTotal += row.input_tokens_total;
  acc.outputTokensTotal += row.output_tokens_total;
  acc.ttsPrimaryCharsTotal += row.tts_primary_chars_total;
  acc.ttsHedgedExtraCharsTotal += row.tts_hedged_extra_chars_total;
  acc.synthesizedStandardSecTotal += row.synthesized_standard_sec_total;
  acc.publicCacheSavedSecTotal += row.public_cache_saved_sec_total;

  const existingStage = acc.stageTokens.get(row.llm_stage) ?? { inputTokens: 0, outputTokens: 0 };
  acc.stageTokens.set(row.llm_stage, {
    inputTokens: existingStage.inputTokens + row.input_tokens_total,
    outputTokens: existingStage.outputTokens + row.output_tokens_total,
  });

  if (llmCard !== undefined) {
    acc.llmSpendCost +=
      (row.input_tokens_total / 1000) * llmCard.input_per_1k_tokens_cost +
      (row.output_tokens_total / 1000) * llmCard.output_per_1k_tokens_cost;
  }

  if (ttsCard !== undefined) {
    acc.ttsPrimarySpendCost +=
      (row.tts_primary_chars_total / 10_000) * ttsCard.synth_per_10k_chars_cost;
    acc.ttsHedgedExtraSpendCost +=
      (row.tts_hedged_extra_chars_total / 10_000) * ttsCard.synth_per_10k_chars_cost;

    const charsPerStandardSec =
      row.synthesized_standard_sec_total > 0
        ? row.tts_primary_chars_total / row.synthesized_standard_sec_total
        : FALLBACK_CHARS_PER_STANDARD_SEC;
    const savedChars = row.public_cache_saved_sec_total * charsPerStandardSec;
    acc.cacheSavedCost += (savedChars / 10_000) * ttsCard.synth_per_10k_chars_cost;
  }
}

export interface CalculateComputeCostParams {
  rollups: readonly DailyComputeRollupRow[];
  rateCards: readonly ProviderRateCard[];
  netSubscriptionRevenue: number;
  costWarnThresholdPct: number;
}

export function calculateComputeCostReport(
  params: CalculateComputeCostParams,
): ComputeCostReportResponse {
  const acc = createInitialAccumulator();
  for (const row of params.rollups) {
    accumulateRollupRow(acc, row, params.rateCards);
  }

  const estimatedTotalCost = roundCurrency(
    acc.llmSpendCost + acc.ttsPrimarySpendCost + acc.ttsHedgedExtraSpendCost,
  );
  const estimatedHedgedExtraCost = roundCurrency(acc.ttsHedgedExtraSpendCost);
  const estimatedCacheSavedCost = roundCurrency(acc.cacheSavedCost);

  let costToRevenueRatioPct = 0;
  if (params.netSubscriptionRevenue > 0) {
    costToRevenueRatioPct = roundPct((estimatedTotalCost / params.netSubscriptionRevenue) * 100);
  } else if (estimatedTotalCost > 0) {
    costToRevenueRatioPct = 100;
  }

  const costWarnTriggered = costToRevenueRatioPct > params.costWarnThresholdPct;
  const stageBreakdown = ORDERED_LLM_STAGES.map((stage) => {
    const totals = acc.stageTokens.get(stage) ?? { inputTokens: 0, outputTokens: 0 };
    return {
      llm_stage: stage,
      input_tokens: totals.inputTokens,
      output_tokens: totals.outputTokens,
    };
  });

  return {
    input_tokens_total: acc.inputTokensTotal,
    output_tokens_total: acc.outputTokensTotal,
    tts_primary_chars_total: acc.ttsPrimaryCharsTotal,
    tts_hedged_extra_chars_total: acc.ttsHedgedExtraCharsTotal,
    synthesized_standard_sec_total: acc.synthesizedStandardSecTotal,
    public_cache_saved_sec_total: acc.publicCacheSavedSecTotal,
    financial_fields_visible: true,
    estimated_total_cost: estimatedTotalCost,
    estimated_hedged_extra_cost: estimatedHedgedExtraCost,
    estimated_cache_saved_cost: estimatedCacheSavedCost,
    cost_to_revenue_ratio_pct: costToRevenueRatioPct,
    cost_warn_threshold_pct: params.costWarnThresholdPct,
    cost_warn_triggered: costWarnTriggered,
    stage_breakdown: stageBreakdown,
  };
}
