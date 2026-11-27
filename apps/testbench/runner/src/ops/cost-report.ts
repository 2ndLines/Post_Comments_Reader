import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import {
  type CreditRatesConfig,
  CreditRatesConfigSchema,
  type VendorPricingConfig,
  VendorPricingConfigSchema,
} from "@pcr/config-schema";
import type {
  BudgetLedgerEntry,
  CostBreakdownBucket,
  CostBreakdownReport,
  CostModelCategory,
  RegionCode,
  TierCode,
} from "@pcr/contracts";
import { loadYamlConfigFile } from "@pcr/server";
import type { TestbenchStorePorts } from "../store/ports.ts";

export interface PricingVersionMetadata {
  readonly pricing_config_version: string;
  readonly pricing_source_path: string;
  readonly credit_rates_source_path: string;
  readonly usd_to_cny_rate: number;
  readonly credit_effective_from_epoch_ms: number;
  readonly vendor_pricing: VendorPricingConfig;
  readonly credit_rates: CreditRatesConfig;
}

export interface ExtendedCostBreakdownReport extends CostBreakdownReport {
  readonly by_vendor: Readonly<
    Record<string, { readonly cost_micros: number; readonly debit_mc: number }>
  >;
  readonly by_task: Readonly<
    Record<string, { readonly cost_micros: number; readonly count: number }>
  >;
  readonly by_tier: Readonly<
    Record<TierCode, { readonly cost_micros: number; readonly debit_mc: number }>
  >;
  readonly by_branch: Readonly<
    Record<string, { readonly cost_micros: number; readonly debit_mc: number }>
  >;
  readonly by_model_category: Readonly<
    Record<CostModelCategory, { readonly cost_micros: number; readonly debit_mc: number }>
  >;
  readonly pricing_meta: {
    readonly pricing_config_version: string;
    readonly pricing_source_path: string;
    readonly credit_rates_source_path: string;
    readonly usd_to_cny_rate: number;
    readonly credit_effective_from_epoch_ms: number;
  };
}

function regionFileStem(regionCode: RegionCode): "cn" | "intl" {
  return regionCode === "CN-Region" ? "cn" : "intl";
}

export function loadRegionPricingAndCreditRates(
  regionCode: RegionCode,
  configDir: string,
): PricingVersionMetadata {
  const stem = regionFileStem(regionCode);
  const pricingRel = path.join("vendors", "pricing", `${stem}.yaml`);
  const ratesRel = path.join("credit-rates", `${stem}.yaml`);
  const pricingFull = path.join(configDir, pricingRel);
  const ratesFull = path.join(configDir, ratesRel);

  const vendorPricing = loadYamlConfigFile(pricingFull, VendorPricingConfigSchema);
  const creditRates = loadYamlConfigFile(ratesFull, CreditRatesConfigSchema);

  const hash = crypto
    .createHash("sha256")
    .update(fs.readFileSync(pricingFull, "utf8"))
    .update(fs.readFileSync(ratesFull, "utf8"))
    .digest("hex")
    .slice(0, 8);

  return {
    pricing_config_version: `v${vendorPricing.schema_version}-cr${creditRates.effective_from_epoch_ms}-${hash}`,
    pricing_source_path: `config/${pricingRel}`,
    credit_rates_source_path: `config/${ratesRel}`,
    usd_to_cny_rate: vendorPricing.usd_to_cny_rate,
    credit_effective_from_epoch_ms: creditRates.effective_from_epoch_ms,
    vendor_pricing: vendorPricing,
    credit_rates: creditRates,
  };
}

function classifyBranchFromCategory(category: CostModelCategory): string {
  return category === "translate" ? "cross_lang_translate" : "same_lang_or_shared";
}

function createEmptyCategoryMap(): Record<
  CostModelCategory,
  { cost_micros: number; debit_mc: number }
> {
  return {
    text_gen: { cost_micros: 0, debit_mc: 0 },
    translate: { cost_micros: 0, debit_mc: 0 },
    tts_standard: { cost_micros: 0, debit_mc: 0 },
    tts_neural: { cost_micros: 0, debit_mc: 0 },
  };
}

function createEmptyTierMap(): Record<TierCode, { cost_micros: number; debit_mc: number }> {
  return {
    FREE: { cost_micros: 0, debit_mc: 0 },
    PLUS: { cost_micros: 0, debit_mc: 0 },
    PRO: { cost_micros: 0, debit_mc: 0 },
  };
}

function accumulateEntryIntoMaps(params: {
  readonly entry: BudgetLedgerEntry;
  readonly tierCode: TierCode;
  readonly byVendor: Record<string, { cost_micros: number; debit_mc: number }>;
  readonly byTier: Record<TierCode, { cost_micros: number; debit_mc: number }>;
  readonly byBranch: Record<string, { cost_micros: number; debit_mc: number }>;
  readonly byCategory: Record<CostModelCategory, { cost_micros: number; debit_mc: number }>;
  readonly bucketMap: Map<string, CostBreakdownBucket>;
  readonly seenRunIds: Set<string>;
  readonly audioDurationSecByRun: ReadonlyMap<string, number>;
}): void {
  const { entry } = params;
  const vendorBucket = params.byVendor[entry.vendor_id] ?? { cost_micros: 0, debit_mc: 0 };
  vendorBucket.cost_micros += entry.cost_micros;
  vendorBucket.debit_mc += entry.debit_mc;
  params.byVendor[entry.vendor_id] = vendorBucket;

  params.byTier[params.tierCode].cost_micros += entry.cost_micros;
  params.byTier[params.tierCode].debit_mc += entry.debit_mc;

  const branch = classifyBranchFromCategory(entry.model_category);
  const branchBucket = params.byBranch[branch] ?? { cost_micros: 0, debit_mc: 0 };
  branchBucket.cost_micros += entry.cost_micros;
  branchBucket.debit_mc += entry.debit_mc;
  params.byBranch[branch] = branchBucket;

  params.byCategory[entry.model_category].cost_micros += entry.cost_micros;
  params.byCategory[entry.model_category].debit_mc += entry.debit_mc;

  const bucketKey = `${entry.model_category}:${params.tierCode}`;
  const prevBucket = params.bucketMap.get(bucketKey);
  const runAudioSec = params.seenRunIds.has(entry.run_id)
    ? 0
    : (params.audioDurationSecByRun.get(entry.run_id) ?? 60);
  const postIncrement = params.seenRunIds.has(entry.run_id) ? 0 : 1;
  params.seenRunIds.add(entry.run_id);

  params.bucketMap.set(bucketKey, {
    model_category: entry.model_category,
    tier_code: params.tierCode,
    cost_micros: (prevBucket?.cost_micros ?? 0) + entry.cost_micros,
    debit_mc: (prevBucket?.debit_mc ?? 0) + entry.debit_mc,
    audio_duration_sec: (prevBucket?.audio_duration_sec ?? 0) + runAudioSec,
    post_count: (prevBucket?.post_count ?? 0) + postIncrement,
  });
}

export async function buildCostBreakdownReport(params: {
  readonly store: TestbenchStorePorts;
  readonly regionCode: RegionCode;
  readonly configDir: string;
}): Promise<ExtendedCostBreakdownReport> {
  const pricing = loadRegionPricingAndCreditRates(params.regionCode, params.configDir);
  const entries = await params.store.budget_ledger.list(params.regionCode);
  const runs = await params.store.runs.list({ regionCode: params.regionCode });

  const byVendor: Record<string, { cost_micros: number; debit_mc: number }> = {};
  const byTask: Record<string, { cost_micros: number; count: number }> = {};
  const byTier = createEmptyTierMap();
  const byBranch: Record<string, { cost_micros: number; debit_mc: number }> = {};
  const byCategory = createEmptyCategoryMap();
  const bucketMap = new Map<string, CostBreakdownBucket>();
  const seenRunIds = new Set<string>();
  const audioDurationSecByRun = new Map<string, number>();

  for (const run of runs) {
    const calls = await params.store.vendor_calls.listByRunId(run.run_id);
    for (const call of calls) {
      const prevTask = byTask[call.task_kind] ?? { cost_micros: 0, count: 0 };
      prevTask.cost_micros += call.cost_micros;
      prevTask.count += 1;
      byTask[call.task_kind] = prevTask;
    }
    const sec = Math.max(1, Math.round(run.duration_ms / 1000));
    audioDurationSecByRun.set(run.run_id, sec);
  }

  let totalCostMicros = 0;
  let totalDebitMc = 0;
  for (const entry of entries) {
    totalCostMicros += entry.cost_micros;
    totalDebitMc += entry.debit_mc;
    accumulateEntryIntoMaps({
      entry,
      tierCode: "PRO",
      byVendor,
      byTier,
      byBranch,
      byCategory,
      bucketMap,
      seenRunIds,
      audioDurationSecByRun,
    });
  }

  const buckets = [...bucketMap.values()];
  const totalPosts = Math.max(0, seenRunIds.size);
  const totalAudioSec = buckets.reduce((sum, b) => sum + b.audio_duration_sec, 0);
  const costPerAudioMinMicros =
    totalAudioSec > 0 ? Math.round((totalCostMicros * 60) / totalAudioSec) : 0;
  const costPerPostMicros = totalPosts > 0 ? Math.round(totalCostMicros / totalPosts) : 0;
  const avgDebitMcPerPost = totalPosts > 0 ? Math.round(totalDebitMc / totalPosts) : 0;
  const costToDebitRatio =
    totalDebitMc > 0 ? Math.round((totalCostMicros / totalDebitMc) * 10000) / 10000 : 0;

  return {
    region_code: params.regionCode,
    pricing_config_version: pricing.pricing_config_version,
    currency: params.regionCode === "CN-Region" ? "CNY" : "USD",
    total_cost_micros: totalCostMicros,
    cost_per_audio_min_micros: costPerAudioMinMicros,
    cost_per_post_micros: costPerPostMicros,
    avg_debit_mc_per_post: avgDebitMcPerPost,
    cost_to_debit_ratio: costToDebitRatio,
    buckets,
    by_vendor: byVendor,
    by_task: byTask,
    by_tier: byTier,
    by_branch: byBranch,
    by_model_category: byCategory,
    pricing_meta: {
      pricing_config_version: pricing.pricing_config_version,
      pricing_source_path: pricing.pricing_source_path,
      credit_rates_source_path: pricing.credit_rates_source_path,
      usd_to_cny_rate: pricing.usd_to_cny_rate,
      credit_effective_from_epoch_ms: pricing.credit_effective_from_epoch_ms,
    },
  };
}
