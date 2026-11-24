import { z } from "zod";
import {
  type RegionCode,
  RegionCodeSchema,
  type SubscriptionTier,
  SubscriptionTierSchema,
} from "./contracts";

export const TtsCurrencyCodeSchema = z.enum(["CNY", "USD"]);
export type TtsCurrencyCode = z.infer<typeof TtsCurrencyCodeSchema>;

export const VendorRegionScopeSchema = z.enum(["CN-Region", "Global-Region", "ALL-Regions"]);
export type VendorRegionScope = z.infer<typeof VendorRegionScopeSchema>;

export const GLOBAL_ONLY_VENDOR_KEYS: ReadonlySet<string> = new Set([
  "openai",
  "openai_speech",
  "gemini",
  "gemini_tts",
  "anthropic",
  "elevenlabs",
]);

const GLOBAL_ONLY_PROTOCOLS: ReadonlySet<string> = new Set([
  "gemini_native",
  "anthropic_native",
  "gemini_tts",
  "elevenlabs",
]);

const GLOBAL_ONLY_HOST_MARKERS: readonly string[] = [
  "api.openai.com",
  "api.anthropic.com",
  "generativelanguage.googleapis.com",
  "api.elevenlabs.io",
];

export function isGlobalOnlyVendor(params: {
  readonly vendorKey?: string | undefined;
  readonly protocol?: string | undefined;
  readonly baseUrl?: string | undefined;
}): boolean {
  const key = (params.vendorKey ?? "").trim().toLowerCase();
  if (GLOBAL_ONLY_VENDOR_KEYS.has(key)) {
    return true;
  }
  const proto = (params.protocol ?? "").trim().toLowerCase();
  if (GLOBAL_ONLY_PROTOCOLS.has(proto)) {
    return true;
  }
  const url = (params.baseUrl ?? "").trim().toLowerCase();
  return GLOBAL_ONLY_HOST_MARKERS.some((marker) => url.includes(marker));
}

export function vendorRegionMatches(
  vendorRegion: VendorRegionScope,
  targetRegion: RegionCode,
  guard?: {
    readonly vendorKey?: string | undefined;
    readonly protocol?: string | undefined;
    readonly baseUrl?: string | undefined;
  },
): boolean {
  if (targetRegion === "CN-Region" && guard && isGlobalOnlyVendor(guard)) {
    return false;
  }
  return vendorRegion === targetRegion || vendorRegion === "ALL-Regions";
}

export function resolveConcreteRegion(
  scope: VendorRegionScope,
  fallback: RegionCode = "CN-Region",
): RegionCode {
  return scope === "ALL-Regions" ? fallback : scope;
}

export const TtsBillingModeSchema = z.enum(["PER_10K_CHARS", "PER_MINUTE_AUDIO", "PER_1M_TOKENS"]);
export type TtsBillingMode = z.infer<typeof TtsBillingModeSchema>;

export const TtsVendorCategorySchema = z.enum(["NEURAL_TTS", "LLM_TTS"]);
export type TtsVendorCategory = z.infer<typeof TtsVendorCategorySchema>;

export const TtsBillingConfigSchema = z
  .object({
    currency: TtsCurrencyCodeSchema,
    billing_mode: TtsBillingModeSchema,
    price_rate: z.number().min(0).max(1_000_000),
  })
  .strict();
export type TtsBillingConfig = z.infer<typeof TtsBillingConfigSchema>;

export interface TtsSliceCostBreakdown {
  readonly originalCurrency: TtsCurrencyCode;
  readonly originalAmount: number;
  readonly costCny: number;
  readonly costUsd: number;
}

export interface RoutingPolicyConfig {
  readonly t_hedge_ms: number;
  readonly t_tts_timeout_ms: number;
  readonly usd_to_cny_rate: number;
  readonly max_run_budget_cny: number;
  readonly free_tier_prefer_macos_offline: boolean;
  readonly public_domain_whitelist: readonly string[];
  readonly updated_at_ms: number;
}

export interface SimVendorCandidate {
  readonly id: string;
  readonly display_name: string;
  readonly vendor_category: TtsVendorCategory;
  readonly region: VendorRegionScope;
  readonly enabled: boolean;
  readonly priority: number;
  readonly has_api_key: boolean;
  readonly billing: TtsBillingConfig;
  readonly preset_vendor_key?: string;
  readonly protocol?: string;
  readonly base_url?: string;
}

export interface RouteSimulationRow {
  readonly vendor_id: string;
  readonly display_name: string;
  readonly vendor_category: string;
  readonly region: VendorRegionScope;
  readonly eligible: boolean;
  readonly role_in_chain: "PRIMARY" | "SECONDARY" | "STANDBY" | "INELIGIBLE";
  readonly reason: string;
  readonly single_post_raw_cost_cny: number;
  readonly single_post_net_cost_cny: number;
  readonly single_post_saved_cny: number;
  readonly ten_k_posts_net_cost_cny: number;
  readonly ten_k_posts_net_cost_usd: number;
}

export interface RouteSimulationResponse {
  readonly region_code: RegionCode;
  readonly subscription_tier: SubscriptionTier;
  readonly expected_cache_hit_rate_pct: number;
  readonly usd_to_cny_rate: number;
  readonly max_run_budget_cny: number;
  readonly primary_vendor_id: string;
  readonly secondary_vendor_id: string;
  readonly route_reason: string;
  readonly max_concurrent_posts_within_budget: number;
  readonly candidates: readonly RouteSimulationRow[];
}

export const RouteSimulationInputSchema = z.object({
  region_code: RegionCodeSchema.optional(),
  subscription_tier: SubscriptionTierSchema.optional(),
  char_count: z.number().min(1).max(500_000).optional(),
  total_chars: z.number().min(1).max(500_000).optional(),
  slice_count: z.number().int().min(1).max(2_000).optional(),
  estimated_duration_sec: z.number().min(1).max(36_000).optional(),
  expected_cache_hit_rate_pct: z.number().min(0).max(100).optional(),
});

function roundCurrency(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) {
    return 0;
  }
  return Number(amount.toFixed(6));
}

function computeRawUnitsAmount(
  billing: TtsBillingConfig,
  charCount: number,
  durationMs: number,
): number {
  const safeChars = Math.max(0, charCount);
  const safeDurationMs = Math.max(0, durationMs);

  switch (billing.billing_mode) {
    case "PER_10K_CHARS":
      return (safeChars / 10_000) * billing.price_rate;
    case "PER_MINUTE_AUDIO":
      return (safeDurationMs / 60_000) * billing.price_rate;
    case "PER_1M_TOKENS": {
      const estimatedTokens = Math.max(
        1,
        Math.ceil(safeChars * 1.5 + (safeDurationMs / 1000) * 25),
      );
      return (estimatedTokens / 1_000_000) * billing.price_rate;
    }
  }
}

export function computeTtsSliceCost(params: {
  readonly billing: TtsBillingConfig | null;
  readonly charCount: number;
  readonly durationMs: number;
  readonly usdToCnyRate: number;
}): TtsSliceCostBreakdown {
  if (!params.billing || params.billing.price_rate <= 0) {
    return {
      originalCurrency: params.billing?.currency ?? "CNY",
      originalAmount: 0,
      costCny: 0,
      costUsd: 0,
    };
  }
  const safeRate = params.usdToCnyRate > 0 ? params.usdToCnyRate : 7.2;
  const rawOriginal = computeRawUnitsAmount(params.billing, params.charCount, params.durationMs);
  const rawCny = params.billing.currency === "USD" ? rawOriginal * safeRate : rawOriginal;
  const rawUsd = params.billing.currency === "USD" ? rawOriginal : rawOriginal / safeRate;

  return {
    originalCurrency: params.billing.currency,
    originalAmount: roundCurrency(rawOriginal),
    costCny: roundCurrency(rawCny),
    costUsd: roundCurrency(rawUsd),
  };
}

function evaluateCandidateEligibility(
  vendor: SimVendorCandidate,
  regionCode: RegionCode,
): { readonly eligible: boolean; readonly reason: string } {
  if (
    !vendorRegionMatches(vendor.region, regionCode, {
      vendorKey: vendor.preset_vendor_key,
      protocol: vendor.protocol,
      baseUrl: vendor.base_url,
    })
  ) {
    return { eligible: false, reason: `region_mismatch:${vendor.region}!=${regionCode}` };
  }
  if (!vendor.enabled) {
    return { eligible: false, reason: "disabled" };
  }
  if (!vendor.has_api_key) {
    return { eligible: false, reason: "missing_api_key" };
  }
  return { eligible: true, reason: "eligible_same_region" };
}

function buildPostSimulationRow(params: {
  readonly vendorId: string;
  readonly displayName: string;
  readonly vendorCategory: string;
  readonly region: VendorRegionScope;
  readonly eligible: boolean;
  readonly roleInChain: RouteSimulationRow["role_in_chain"];
  readonly reason: string;
  readonly rawCostCny: number;
  readonly hitRatio: number;
  readonly usdToCnyRate: number;
}): RouteSimulationRow {
  const safeRate = params.usdToCnyRate > 0 ? params.usdToCnyRate : 7.2;
  const netCostCny = params.rawCostCny * (1 - params.hitRatio);
  const savedCny = Math.max(0, params.rawCostCny - netCostCny);
  const tenKCny = netCostCny * 10_000;
  return {
    vendor_id: params.vendorId,
    display_name: params.displayName,
    vendor_category: params.vendorCategory,
    region: params.region,
    eligible: params.eligible,
    role_in_chain: params.roleInChain,
    reason: params.reason,
    single_post_raw_cost_cny: roundCurrency(params.rawCostCny),
    single_post_net_cost_cny: roundCurrency(netCostCny),
    single_post_saved_cny: roundCurrency(savedCny),
    ten_k_posts_net_cost_cny: Number(tenKCny.toFixed(4)),
    ten_k_posts_net_cost_usd: Number((tenKCny / safeRate).toFixed(4)),
  };
}

function selectPrimaryAndSecondaryIds(params: {
  readonly eligibleCloudIds: readonly string[];
  readonly subscriptionTier: SubscriptionTier;
  readonly freePreferMacos: boolean;
  readonly macosAvailable: boolean;
}): {
  readonly primaryId: string;
  readonly secondaryId: string;
  readonly routeReason: string;
} {
  const firstCloud = params.eligibleCloudIds[0];
  const secondCloud = params.eligibleCloudIds[1];

  if (params.subscriptionTier === "FREE" && params.freePreferMacos && params.macosAvailable) {
    return {
      primaryId: "macos-native-say",
      secondaryId: firstCloud ?? "deterministic-wav-fallback",
      routeReason: "free_tier_host_os_preferred",
    };
  }
  if (firstCloud) {
    return {
      primaryId: firstCloud,
      secondaryId:
        secondCloud ?? (params.macosAvailable ? "macos-native-say" : "deterministic-wav-fallback"),
      routeReason: secondCloud
        ? "multi_vendor_primary_with_same_region_failover"
        : "single_vendor_with_local_fallback",
    };
  }
  const fallbackPrimary = params.macosAvailable ? "macos-native-say" : "deterministic-wav-fallback";
  return {
    primaryId: fallbackPrimary,
    secondaryId: "deterministic-wav-fallback",
    routeReason: params.macosAvailable
      ? "no_cloud_key_os_fallback"
      : "no_cloud_key_deterministic_fallback",
  };
}

function resolveRoleInChain(
  vendorId: string,
  eligible: boolean,
  primaryId: string,
  secondaryId: string,
): RouteSimulationRow["role_in_chain"] {
  if (!eligible) {
    return "INELIGIBLE";
  }
  if (vendorId === primaryId) {
    return "PRIMARY";
  }
  if (vendorId === secondaryId) {
    return "SECONDARY";
  }
  return "STANDBY";
}

export function simulateTtsRoutingCosts(params: {
  readonly regionCode: RegionCode;
  readonly subscriptionTier: SubscriptionTier;
  readonly charCount: number;
  readonly sliceCount: number;
  readonly estimatedDurationMs?: number;
  readonly expectedCacheHitRatePct: number;
  readonly policy: RoutingPolicyConfig;
  readonly macosAvailable: boolean;
  readonly vendors: readonly SimVendorCandidate[];
}): RouteSimulationResponse {
  const hitPct = Math.min(100, Math.max(0, params.expectedCacheHitRatePct));
  const hitRatio = hitPct / 100;
  const estDurationMs =
    params.estimatedDurationMs ?? Math.max(params.sliceCount * 800, params.charCount * 135);

  const sortedVendors = [...params.vendors].sort(
    (a, b) => a.priority - b.priority || a.id.localeCompare(b.id),
  );
  const eligibleCloudIds = sortedVendors
    .filter((v) => evaluateCandidateEligibility(v, params.regionCode).eligible)
    .map((v) => v.id);

  const selected = selectPrimaryAndSecondaryIds({
    eligibleCloudIds,
    subscriptionTier: params.subscriptionTier,
    freePreferMacos: params.policy.free_tier_prefer_macos_offline,
    macosAvailable: params.macosAvailable,
  });

  const rows: RouteSimulationRow[] = [];
  if (params.macosAvailable) {
    rows.push(
      buildPostSimulationRow({
        vendorId: "macos-native-say",
        displayName: "macOS Native Speech (本机离线零成本底座)",
        vendorCategory: "HOST_OS_OFFLINE",
        region: params.regionCode,
        eligible: true,
        roleInChain: resolveRoleInChain(
          "macos-native-say",
          true,
          selected.primaryId,
          selected.secondaryId,
        ),
        reason:
          params.subscriptionTier === "FREE" && params.policy.free_tier_prefer_macos_offline
            ? "free_tier_host_os_preferred"
            : "local_zero_cost_standby",
        rawCostCny: 0,
        hitRatio,
        usdToCnyRate: params.policy.usd_to_cny_rate,
      }),
    );
  }

  for (const vendor of sortedVendors) {
    const check = evaluateCandidateEligibility(vendor, params.regionCode);
    const sliceCost = computeTtsSliceCost({
      billing: vendor.billing,
      charCount: params.charCount,
      durationMs: estDurationMs,
      usdToCnyRate: params.policy.usd_to_cny_rate,
    });
    rows.push(
      buildPostSimulationRow({
        vendorId: vendor.id,
        displayName: vendor.display_name,
        vendorCategory: vendor.vendor_category,
        region: vendor.region,
        eligible: check.eligible,
        roleInChain: resolveRoleInChain(
          vendor.id,
          check.eligible,
          selected.primaryId,
          selected.secondaryId,
        ),
        reason: check.reason,
        rawCostCny: sliceCost.costCny,
        hitRatio,
        usdToCnyRate: params.policy.usd_to_cny_rate,
      }),
    );
  }

  const primaryRow = rows.find((r) => r.vendor_id === selected.primaryId);
  const netPrimaryCny = primaryRow?.single_post_net_cost_cny ?? 0;
  const maxPostsWithinBudget =
    netPrimaryCny > 0 ? Math.floor(params.policy.max_run_budget_cny / netPrimaryCny) : 100_000;

  return {
    region_code: params.regionCode,
    subscription_tier: params.subscriptionTier,
    expected_cache_hit_rate_pct: hitPct,
    usd_to_cny_rate: params.policy.usd_to_cny_rate,
    max_run_budget_cny: params.policy.max_run_budget_cny,
    primary_vendor_id: selected.primaryId,
    secondary_vendor_id: selected.secondaryId,
    route_reason: selected.routeReason,
    max_concurrent_posts_within_budget: maxPostsWithinBudget,
    candidates: rows,
  };
}
