import { asBoolean, asNumber, asRecord } from "@/lib/api-normalizers";
import { requestJson } from "@/lib/api/core";
import type {
  DiscoveredLlmModel,
  LlmBillingConfig,
  LlmCatalogPreset,
  LlmInferenceParams,
  LlmModelDiscoveryResult,
  LlmProbeResult,
  LlmProtocolKind,
  LlmVendorInstance,
  MacosNativeStatus,
  ProviderAccountView,
  ProviderHubSnapshot,
  ProviderModelDiscoverResult,
  ProviderVoiceDiscoverResult,
  PublicAudioCacheStats,
  RegionCode,
  RouteSimulationResponse,
  RoutingPolicyConfig,
  StoredModelMetadata,
  SubscriptionTier,
  TtsAuditionResponse,
  TtsBillingConfig,
  TtsCatalogPreset,
  TtsProtocolKind,
  TtsVendorCategory,
  TtsVendorInstance,
  VendorRegionScope,
} from "@/types/workbench";

export async function apiFetchLlmCatalog(): Promise<LlmCatalogPreset[]> {
  const raw = await requestJson<{ presets?: LlmCatalogPreset[] }>(
    "/v2/ops/orchestrator/catalog/llm-vendors",
  );
  return Array.isArray(raw.presets) ? raw.presets : [];
}

export async function apiListLlmVendors(): Promise<LlmVendorInstance[]> {
  const raw = await requestJson<{ vendors?: LlmVendorInstance[] }>(
    "/v2/ops/orchestrator/vendors/llm",
  );
  return Array.isArray(raw.vendors) ? raw.vendors : [];
}

export async function apiSaveLlmVendor(payload: {
  id?: string;
  provider_id?: string | null;
  preset_vendor_key: string;
  display_name: string;
  region: VendorRegionScope;
  protocol: string;
  base_url: string;
  api_key?: string;
  model_id: string;
  enabled: boolean;
  priority: number;
  roles: string[];
  timeout_ms: number;
  billing: LlmBillingConfig;
  inference_params: LlmInferenceParams;
  supported_languages?: string[];
}): Promise<LlmVendorInstance> {
  const raw = await requestJson<{ vendor: LlmVendorInstance }>("/v2/ops/orchestrator/vendors/llm", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return raw.vendor;
}

export async function apiDeleteLlmVendor(vendorId: string): Promise<void> {
  await requestJson(`/v2/ops/orchestrator/vendors/llm/${encodeURIComponent(vendorId)}`, {
    method: "DELETE",
  });
}

export async function apiProbeLlmVendor(payload: {
  vendor_id?: string;
  protocol?: string;
  base_url?: string;
  api_key?: string;
  model_id?: string;
  billing?: LlmBillingConfig;
  inference_params?: LlmInferenceParams;
}): Promise<LlmProbeResult> {
  return requestJson<LlmProbeResult>("/v2/ops/orchestrator/vendors/llm/probe", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function apiDiscoverLlmModels(payload: {
  vendor_id?: string;
  protocol?: string;
  base_url?: string;
  api_key?: string;
  timeout_ms?: number;
}): Promise<LlmModelDiscoveryResult> {
  const raw = await requestJson<LlmModelDiscoveryResult>(
    "/v2/ops/orchestrator/vendors/llm/models",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  const models: DiscoveredLlmModel[] = Array.isArray(raw.models) ? raw.models : [];
  return { ...raw, models };
}

export async function apiFetchProviderHub(): Promise<ProviderHubSnapshot> {
  const raw = await requestJson<Partial<ProviderHubSnapshot>>("/v2/ops/providers/hub");
  return {
    catalog_vendors: Array.isArray(raw.catalog_vendors) ? raw.catalog_vendors : [],
    providers: Array.isArray(raw.providers) ? raw.providers : [],
    stored_models: Array.isArray(raw.stored_models) ? raw.stored_models : [],
  };
}

export async function apiSaveProviderAccount(payload: {
  id?: string;
  vendor_key: string;
  display_name: string;
  region: VendorRegionScope;
  api_key?: string;
  app_id?: string;
  group_id?: string;
  default_llm_base_url?: string;
  default_tts_base_url?: string;
}): Promise<ProviderAccountView> {
  const raw = await requestJson<{ provider: ProviderAccountView }>("/v2/ops/providers", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return raw.provider;
}

export async function apiDeleteProviderAccount(providerId: string): Promise<void> {
  await requestJson(`/v2/ops/providers/${encodeURIComponent(providerId)}`, {
    method: "DELETE",
  });
}

export async function apiDiscoverProviderModels(
  providerId: string,
  payload: { base_url?: string; protocol?: LlmProtocolKind; timeout_ms?: number } = {},
): Promise<ProviderModelDiscoverResult> {
  const raw = await requestJson<Partial<ProviderModelDiscoverResult>>(
    `/v2/ops/providers/${encodeURIComponent(providerId)}/models/discover`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  return {
    ok: raw.ok === true,
    latency_ms: typeof raw.latency_ms === "number" ? raw.latency_ms : 0,
    discovered_count: typeof raw.discovered_count === "number" ? raw.discovered_count : 0,
    stored_models: Array.isArray(raw.stored_models) ? raw.stored_models : [],
    ...(raw.notice ? { notice: raw.notice } : {}),
    ...(raw.error_detail ? { error_detail: raw.error_detail } : {}),
  };
}

export async function apiDiscoverProviderVoices(
  providerId: string,
  payload: {
    protocol: TtsProtocolKind;
    base_url?: string;
    model_id?: string;
    timeout_ms?: number;
  },
): Promise<ProviderVoiceDiscoverResult> {
  const raw = await requestJson<Partial<ProviderVoiceDiscoverResult>>(
    `/v2/ops/providers/${encodeURIComponent(providerId)}/voices/discover`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  return {
    ok: raw.ok === true,
    supported: raw.supported === true,
    latency_ms: typeof raw.latency_ms === "number" ? raw.latency_ms : 0,
    discovered_count: typeof raw.discovered_count === "number" ? raw.discovered_count : 0,
    voices: Array.isArray(raw.voices) ? raw.voices : [],
    stored_models: Array.isArray(raw.stored_models) ? raw.stored_models : [],
    notice: typeof raw.notice === "string" ? raw.notice : "",
    ...(raw.error_detail ? { error_detail: raw.error_detail } : {}),
  };
}

export async function apiAttachProviderModel(
  providerId: string,
  payload:
    | {
        capability: "llm";
        id?: string;
        display_name: string;
        protocol: LlmProtocolKind;
        base_url: string;
        model_id: string;
        enabled: boolean;
        priority: number;
        roles: string[];
        timeout_ms: number;
        billing: LlmBillingConfig;
        inference_params?: LlmInferenceParams;
        supported_languages?: string[];
      }
    | {
        capability: "tts";
        id?: string;
        vendor_category?: TtsVendorCategory;
        display_name: string;
        protocol: TtsProtocolKind;
        base_url: string;
        model_id: string;
        enabled: boolean;
        priority: number;
        timeout_ms: number;
        billing: TtsBillingConfig;
        voice_map: Record<string, string>;
        voices?: { voice_id: string; label: string; lang?: string }[];
        supported_languages?: string[];
      },
): Promise<{
  capability: "llm" | "tts";
  vendor: LlmVendorInstance | TtsVendorInstance;
  model_metadata: StoredModelMetadata;
}> {
  return requestJson(`/v2/ops/providers/${encodeURIComponent(providerId)}/models/attach`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function apiProbeProviderModel(
  providerId: string,
  payload: {
    protocol: LlmProtocolKind;
    base_url: string;
    model_id: string;
    timeout_ms?: number;
    billing?: LlmBillingConfig;
    inference_params?: LlmInferenceParams;
  },
): Promise<LlmProbeResult> {
  return requestJson<LlmProbeResult>(
    `/v2/ops/providers/${encodeURIComponent(providerId)}/models/probe`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export async function apiAuditionProviderModel(
  providerId: string,
  payload: {
    protocol: TtsProtocolKind;
    base_url: string;
    model_id: string;
    voice_id: string;
    text: string;
    cache_domain?: "PUBLIC" | "PRIVATE";
    billing?: TtsBillingConfig;
  },
): Promise<TtsAuditionResponse> {
  return requestJson<TtsAuditionResponse>(
    `/v2/ops/providers/${encodeURIComponent(providerId)}/models/audition`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export async function apiFetchTtsCatalog(): Promise<{
  presets: TtsCatalogPreset[];
  macos_native: MacosNativeStatus;
}> {
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/catalog/tts-vendors");
  const macRec = asRecord(raw.macos_native);
  return {
    presets: Array.isArray(raw.presets) ? (raw.presets as TtsCatalogPreset[]) : [],
    macos_native: {
      available: asBoolean(macRec.available, false),
      total_voices: asNumber(macRec.total_voices, 0),
      featured_voices: Array.isArray(macRec.featured_voices)
        ? (macRec.featured_voices as MacosNativeStatus["featured_voices"])
        : [],
    },
  };
}

export async function apiListTtsVendors(): Promise<{
  vendors: TtsVendorInstance[];
  macos_native: MacosNativeStatus;
  public_cache_stats: PublicAudioCacheStats;
}> {
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/vendors/tts");
  const macRec = asRecord(raw.macos_native);
  const statsRec = asRecord(raw.public_cache_stats);
  return {
    vendors: Array.isArray(raw.vendors) ? (raw.vendors as TtsVendorInstance[]) : [],
    macos_native: {
      available: asBoolean(macRec.available, false),
      total_voices: asNumber(macRec.total_voices, 0),
      featured_voices: Array.isArray(macRec.featured_voices)
        ? (macRec.featured_voices as MacosNativeStatus["featured_voices"])
        : [],
    },
    public_cache_stats: {
      entry_count: asNumber(statsRec.entry_count, 0),
      total_bytes: asNumber(statsRec.total_bytes, 0),
      hit_count: asNumber(statsRec.hit_count, 0),
      miss_count: asNumber(statsRec.miss_count, 0),
      hit_rate_pct: asNumber(statsRec.hit_rate_pct, 0),
    },
  };
}

export async function apiSaveTtsVendor(payload: {
  id?: string;
  provider_id?: string | null;
  preset_vendor_key: string;
  vendor_category: TtsVendorCategory;
  display_name: string;
  region: VendorRegionScope;
  protocol: string;
  base_url: string;
  api_key?: string;
  app_id?: string;
  group_id?: string;
  model_id: string;
  enabled: boolean;
  priority: number;
  timeout_ms: number;
  billing: TtsBillingConfig;
  linked_llm_vendor_id?: string | null;
  voice_map: Record<string, string>;
  supported_languages?: string[];
}): Promise<TtsVendorInstance> {
  const raw = await requestJson<{ vendor: TtsVendorInstance }>("/v2/ops/vendors/tts", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return raw.vendor;
}

export async function apiDeleteTtsVendor(vendorId: string): Promise<void> {
  await requestJson(`/v2/ops/vendors/tts/${encodeURIComponent(vendorId)}`, {
    method: "DELETE",
  });
}

export async function apiAuditionTtsVoice(payload: {
  vendor_id?: string;
  mode?: "vendor" | "draft" | "macos";
  voice_id?: string;
  text: string;
  cache_domain: "PUBLIC" | "PRIVATE";
  draft_vendor?: Record<string, unknown>;
}): Promise<TtsAuditionResponse> {
  return requestJson<TtsAuditionResponse>("/v2/ops/vendors/tts/audition", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function apiFetchRoutingConfig(): Promise<RoutingPolicyConfig> {
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/routing/config");
  const cfg = asRecord(raw.config ?? raw);
  return {
    t_hedge_ms: asNumber(cfg.t_hedge_ms, 650),
    usd_to_cny_rate: asNumber(cfg.usd_to_cny_rate, 7.2),
    max_run_budget_cny: asNumber(cfg.max_run_budget_cny, 5.0),
    free_tier_prefer_macos_offline: asBoolean(cfg.free_tier_prefer_macos_offline, true),
    public_domain_whitelist: Array.isArray(cfg.public_domain_whitelist)
      ? cfg.public_domain_whitelist.filter((x): x is string => typeof x === "string")
      : ["www.reddit.com", "news.ycombinator.com", "v2ex.com"],
  };
}

export async function apiUpdateRoutingConfig(
  config: RoutingPolicyConfig,
): Promise<RoutingPolicyConfig> {
  await requestJson("/v2/ops/routing/config", {
    method: "PUT",
    body: JSON.stringify(config),
  });
  return apiFetchRoutingConfig();
}

export async function apiSimulateRouting(payload: {
  region_code: RegionCode;
  subscription_tier: SubscriptionTier;
  char_count: number;
  slice_count: number;
  expected_cache_hit_rate_pct: number;
}): Promise<RouteSimulationResponse> {
  return requestJson<RouteSimulationResponse>("/v2/ops/routing/simulate", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function apiClearPublicAudioCache(): Promise<PublicAudioCacheStats> {
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/cache/public", {
    method: "DELETE",
  });
  const stats = asRecord(raw.public_cache_stats ?? raw);
  return {
    entry_count: asNumber(stats.entry_count, 0),
    total_bytes: asNumber(stats.total_bytes, 0),
    hit_count: asNumber(stats.hit_count, 0),
    miss_count: asNumber(stats.miss_count, 0),
    hit_rate_pct: asNumber(stats.hit_rate_pct, 0),
  };
}
