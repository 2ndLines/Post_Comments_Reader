import type { Context, Hono } from "hono";
import { z } from "zod";
import {
  TtsBillingConfigSchema,
  isGlobalOnlyVendor,
  resolveConcreteRegion,
} from "../../domain/tts-pricing";
import {
  LlmBillingConfigSchema,
  LlmProtocolKindSchema,
  type PersistentProviderHubStore,
  type ProviderAccountRecord,
  UNIFIED_VENDOR_CATALOG,
  UpsertProviderAccountRequestSchema,
  VoiceOptionSchema,
  classifyDiscoveredModel,
  resolveCanonicalQwenTtsUrl,
} from "./persistent-provider-hub";
import { type PersistentTtsVendorStore, TtsProtocolKindSchema } from "./persistent-tts-store";
import { discoverProviderVoices, mergeVoiceLists } from "./provider-voice-discovery";
import type { ScriptSynthesisService } from "./script-synthesis";

export interface ProviderHubOpsDeps {
  readonly providerHubStore: PersistentProviderHubStore;
  readonly ttsVendorStore: PersistentTtsVendorStore;
  readonly scriptSynthesis: ScriptSynthesisService;
  readonly orchestratorUrl: string;
  readonly fetchImpl: typeof fetch;
}

const DiscoverProviderModelsRequestSchema = z.object({
  base_url: z.string().trim().max(512).optional(),
  protocol: LlmProtocolKindSchema.optional(),
  timeout_ms: z.number().int().min(1000).max(60_000).optional(),
});

const DiscoverProviderVoicesRequestSchema = z.object({
  protocol: TtsProtocolKindSchema,
  base_url: z.string().trim().max(512).optional(),
  model_id: z.string().trim().max(200).optional(),
  timeout_ms: z.number().int().min(1000).max(60_000).optional(),
});

const AttachLlmModelRequestSchema = z.object({
  capability: z.literal("llm"),
  id: z.string().trim().min(1).max(80).optional(),
  display_name: z.string().trim().min(1).max(120),
  protocol: LlmProtocolKindSchema,
  base_url: z.string().trim().min(8).max(512),
  model_id: z.string().trim().min(1).max(200),
  enabled: z.boolean().default(true),
  priority: z.number().int().min(1).max(1000).default(1),
  roles: z.array(z.string().trim().min(1).max(32)).min(1),
  timeout_ms: z.number().int().min(500).max(180_000).default(20_000),
  billing: LlmBillingConfigSchema,
  inference_params: z.record(z.unknown()).optional(),
  supported_languages: z.array(z.string().trim().min(1).max(32)).max(32).optional(),
});

const AttachTtsModelRequestSchema = z.object({
  capability: z.literal("tts"),
  id: z.string().trim().min(1).max(80).optional(),
  vendor_category: z.enum(["NEURAL_TTS", "LLM_TTS"]).optional(),
  display_name: z.string().trim().min(1).max(120),
  protocol: TtsProtocolKindSchema,
  base_url: z.string().trim().max(512),
  model_id: z.string().trim().min(1).max(200),
  enabled: z.boolean().default(true),
  priority: z.number().int().min(1).max(1000).default(1),
  timeout_ms: z.number().int().min(500).max(120_000).default(15_000),
  billing: TtsBillingConfigSchema,
  voice_map: z.record(z.string()).default({}),
  voices: z.array(VoiceOptionSchema).max(300).optional(),
  supported_languages: z.array(z.string().trim().min(1).max(32)).max(32).optional(),
});

const AttachProviderModelRequestSchema = z.discriminatedUnion("capability", [
  AttachLlmModelRequestSchema,
  AttachTtsModelRequestSchema,
]);

const ProbeProviderModelRequestSchema = z.object({
  protocol: LlmProtocolKindSchema,
  base_url: z.string().trim().min(8).max(512),
  model_id: z.string().trim().min(1).max(200),
  timeout_ms: z.number().int().min(500).max(180_000).default(20_000),
  billing: LlmBillingConfigSchema.optional(),
  inference_params: z.record(z.unknown()).optional(),
});

const AuditionProviderModelRequestSchema = z.object({
  protocol: TtsProtocolKindSchema,
  base_url: z.string().trim().max(512),
  model_id: z.string().trim().min(1).max(200),
  voice_id: z.string().trim().min(1).max(128),
  text: z.string().trim().min(1).max(600),
  cache_domain: z.enum(["PUBLIC", "PRIVATE"]).default("PUBLIC"),
  billing: TtsBillingConfigSchema.optional(),
});

async function parseJsonOrNull(c: Context): Promise<unknown | null> {
  try {
    return (await c.req.json()) as unknown;
  } catch {
    return null;
  }
}

function inferDiscoveredTtsProtocol(
  vendorKey: string,
  modelId: string,
): z.infer<typeof TtsProtocolKindSchema> {
  const lower = modelId.toLowerCase();
  if (vendorKey === "qwen") {
    return lower.includes("realtime") || lower.startsWith("cosyvoice")
      ? "dashscope_ws_tts"
      : "dashscope_http_tts";
  }
  if (vendorKey === "gemini") return "gemini_tts";
  if (vendorKey === "deepseek") return "deepseek_tts";
  if (vendorKey === "elevenlabs") return "elevenlabs";
  if (vendorKey === "minimax") return "minimax_t2a";
  if (vendorKey === "volcengine") return "volcengine_http";
  return "openai_speech";
}

function resolveDefaultDiscoveredBaseUrl(
  provider: ProviderAccountRecord,
  capability: "llm" | "tts",
  protocol: string,
  modelId: string,
  overrideBaseUrl?: string,
): string {
  if (capability === "llm") {
    return overrideBaseUrl || provider.default_llm_base_url;
  }
  if (protocol === "dashscope_ws_tts" || protocol === "dashscope_http_tts") {
    return resolveCanonicalQwenTtsUrl(modelId, protocol);
  }
  return provider.default_tts_base_url || provider.default_llm_base_url;
}

async function syncOrchestratorCredentials(
  deps: ProviderHubOpsDeps,
  providerId: string,
  region: ProviderAccountRecord["region"],
  apiKey: string | undefined,
): Promise<void> {
  const cleanBase = deps.orchestratorUrl.replace(/\/+$/, "");
  try {
    await deps.fetchImpl(`${cleanBase}/internal/v2/vendors/llm/sync-provider`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        provider_id: providerId,
        region,
        ...(apiKey && apiKey.trim().length > 0 ? { api_key: apiKey.trim() } : {}),
      }),
    });
  } catch {
    // Non-fatal if orchestrator is temporarily offline during local startup.
  }
}

async function deleteOrchestratorProviderModels(
  deps: ProviderHubOpsDeps,
  providerId: string,
): Promise<void> {
  const cleanBase = deps.orchestratorUrl.replace(/\/+$/, "");
  try {
    await deps.fetchImpl(
      `${cleanBase}/internal/v2/vendors/llm/by-provider/${encodeURIComponent(providerId)}`,
      { method: "DELETE" },
    );
  } catch {
    // Non-fatal when orchestrator is unreachable.
  }
}

function persistDiscoveredModelsBatch(params: {
  readonly deps: ProviderHubOpsDeps;
  readonly provider: ProviderAccountRecord;
  readonly effectiveProtocol: z.infer<typeof LlmProtocolKindSchema>;
  readonly effectiveBaseUrl: string;
  readonly discoveredList: readonly { readonly model_id: string; readonly display_name?: string }[];
}): { readonly keptCount: number; readonly filteredCount: number } {
  const { deps, provider, effectiveProtocol, effectiveBaseUrl, discoveredList } = params;
  let keptCount = 0;
  let filteredCount = 0;
  for (const discovered of discoveredList) {
    const capability = classifyDiscoveredModel(provider.vendor_key, discovered.model_id);
    if (capability === "ignore") {
      filteredCount += 1;
      continue;
    }
    keptCount += 1;
    const existingMeta = deps.providerHubStore.findModelMetadata(
      provider.vendor_key,
      capability,
      discovered.model_id,
    );
    const resolvedProtocol =
      existingMeta?.protocol ??
      (capability === "tts"
        ? inferDiscoveredTtsProtocol(provider.vendor_key, discovered.model_id)
        : effectiveProtocol);
    deps.providerHubStore.upsertModelMetadata({
      vendor_key: provider.vendor_key,
      model_id: discovered.model_id,
      label: existingMeta?.label || discovered.display_name || discovered.model_id,
      capability,
      protocol: resolvedProtocol,
      base_url:
        existingMeta?.base_url ||
        resolveDefaultDiscoveredBaseUrl(
          provider,
          capability,
          resolvedProtocol,
          discovered.model_id,
          effectiveBaseUrl,
        ),
      source: existingMeta?.source === "builtin" ? "builtin" : "discovered",
    });
  }
  return { keptCount, filteredCount };
}

function resolveDiscoverTarget(
  provider: ProviderAccountRecord,
  rawBody: unknown,
): {
  readonly protocol: z.infer<typeof LlmProtocolKindSchema>;
  readonly baseUrl: string;
  readonly timeoutMs: number;
} {
  const parsed = DiscoverProviderModelsRequestSchema.safeParse(rawBody);
  const preset = UNIFIED_VENDOR_CATALOG.find((v) => v.vendor_key === provider.vendor_key);
  const overrides = parsed.success ? parsed.data : {};
  return {
    protocol: overrides.protocol ?? preset?.default_llm_protocol ?? "openai_compatible",
    baseUrl:
      overrides.base_url || provider.default_llm_base_url || preset?.default_llm_base_url || "",
    timeoutMs: overrides.timeout_ms ?? 15_000,
  };
}

async function handleDiscoverProviderModels(
  c: Context,
  deps: ProviderHubOpsDeps,
): Promise<Response> {
  const provider = deps.providerHubStore.getProviderRecord(c.req.param("providerId") ?? "");
  if (!provider) {
    return c.json(
      { ok: false, error_code: "PROVIDER_NOT_FOUND", message: "未找到该厂商凭证" },
      404,
    );
  }
  if (!provider.api_key.trim()) {
    return c.json(
      { ok: false, latency_ms: 0, discovered_count: 0, error_detail: "该厂商尚未配置 API Key" },
      200,
    );
  }
  const target = resolveDiscoverTarget(provider, (await parseJsonOrNull(c)) ?? {});
  if (!target.baseUrl) {
    return c.json(
      {
        ok: true,
        latency_ms: 0,
        discovered_count: 0,
        stored_models: deps.providerHubStore.getMergedModelsMetadata(),
        notice: "该厂商无在线模型列表端点，已加载本地内置与已存模型元数据。",
      },
      200,
    );
  }

  const cleanBase = deps.orchestratorUrl.replace(/\/+$/, "");
  const upstream = await deps.fetchImpl(`${cleanBase}/internal/v2/vendors/llm/models`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      protocol: target.protocol,
      base_url: target.baseUrl,
      api_key: provider.api_key,
      timeout_ms: target.timeoutMs,
      include_tts: true,
    }),
  });
  const body = (await upstream.json()) as {
    readonly ok?: boolean;
    readonly latency_ms?: number;
    readonly error_detail?: string;
    readonly models?: readonly { readonly model_id: string; readonly display_name?: string }[];
  };
  if (!body.ok || !Array.isArray(body.models)) {
    return c.json(
      {
        ok: false,
        latency_ms: body.latency_ms ?? 0,
        discovered_count: 0,
        stored_models: deps.providerHubStore.getMergedModelsMetadata(),
        error_detail: body.error_detail ?? "拉取模型列表失败",
      },
      200,
    );
  }

  const stats = persistDiscoveredModelsBatch({
    deps,
    provider,
    effectiveProtocol: target.protocol,
    effectiveBaseUrl: target.baseUrl,
    discoveredList: body.models,
  });
  const filterNote =
    stats.filteredCount > 0 ? `，已自动过滤 ${stats.filteredCount} 个非文本/非语音模型` : "";
  return c.json(
    {
      ok: true,
      latency_ms: body.latency_ms ?? 0,
      discovered_count: stats.keptCount,
      stored_models: deps.providerHubStore.getMergedModelsMetadata(),
      notice: `已同步 ${stats.keptCount} 个可用文本/语音模型${filterNote}。`,
    },
    200,
  );
}

async function handleAttachLlmModel(
  c: Context,
  deps: ProviderHubOpsDeps,
  provider: ProviderAccountRecord,
  input: z.infer<typeof AttachLlmModelRequestSchema>,
): Promise<Response> {
  const cleanBase = deps.orchestratorUrl.replace(/\/+$/, "");
  const upstream = await deps.fetchImpl(`${cleanBase}/internal/v2/vendors/llm`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...(input.id ? { id: input.id } : {}),
      provider_id: provider.id,
      preset_vendor_key: provider.vendor_key,
      display_name: input.display_name,
      region: provider.region,
      protocol: input.protocol,
      base_url: input.base_url,
      api_key: provider.api_key,
      model_id: input.model_id,
      enabled: input.enabled,
      priority: input.priority,
      roles: input.roles,
      timeout_ms: input.timeout_ms,
      billing: input.billing,
      ...(input.inference_params ? { inference_params: input.inference_params } : {}),
      ...(input.supported_languages ? { supported_languages: input.supported_languages } : {}),
    }),
  });
  const payload = (await upstream.json()) as Record<string, unknown>;
  if (!upstream.ok) {
    return c.json(payload, upstream.status === 422 ? 422 : 502);
  }
  const savedMeta = deps.providerHubStore.upsertModelMetadata({
    vendor_key: provider.vendor_key,
    model_id: input.model_id,
    label: input.display_name,
    capability: "llm",
    protocol: input.protocol,
    base_url: input.base_url,
    ...(input.supported_languages ? { supported_languages: input.supported_languages } : {}),
    llm_billing: input.billing,
    source: "custom",
  });
  return c.json({ capability: "llm", vendor: payload.vendor, model_metadata: savedMeta }, 200);
}

const DEFAULT_TTS_VOICE_SLOTS = [
  "HOST_PRIMARY",
  "OP_DEDICATED",
  "NETIZEN_SLOT_0",
  "NETIZEN_SLOT_1",
  "NETIZEN_SLOT_2",
  "NETIZEN_SLOT_3",
] as const;

function resolveEffectiveVoiceMap(
  explicit: Readonly<Record<string, string>>,
  voices?: readonly { voice_id: string }[],
): Record<string, string> {
  if (Object.keys(explicit).length > 0) {
    return { ...explicit };
  }
  const pool = (voices ?? []).map((v) => v.voice_id.trim()).filter(Boolean);
  if (pool.length === 0) {
    return {};
  }
  const out: Record<string, string> = {};
  for (let i = 0; i < DEFAULT_TTS_VOICE_SLOTS.length; i += 1) {
    const slot = DEFAULT_TTS_VOICE_SLOTS[i];
    const picked = pool[i % pool.length];
    if (slot && picked) {
      out[slot] = picked;
    }
  }
  return out;
}

async function handleAttachTtsModel(
  c: Context,
  deps: ProviderHubOpsDeps,
  provider: ProviderAccountRecord,
  input: z.infer<typeof AttachTtsModelRequestSchema>,
): Promise<Response> {
  const effectiveVoiceMap = resolveEffectiveVoiceMap(input.voice_map, input.voices);
  const savedRes = await deps.ttsVendorStore.upsertVendor(
    {
      ...(input.id ? { id: input.id } : {}),
      provider_id: provider.id,
      preset_vendor_key: provider.vendor_key,
      ...(input.vendor_category ? { vendor_category: input.vendor_category } : {}),
      display_name: input.display_name,
      region: provider.region,
      protocol: input.protocol,
      base_url: input.base_url,
      api_key: provider.api_key,
      ...(provider.app_id ? { app_id: provider.app_id } : {}),
      ...(provider.group_id ? { group_id: provider.group_id } : {}),
      model_id: input.model_id,
      enabled: input.enabled,
      priority: input.priority,
      timeout_ms: input.timeout_ms,
      billing: input.billing,
      linked_llm_vendor_id: null,
      voice_map: effectiveVoiceMap,
      ...(input.supported_languages ? { supported_languages: input.supported_languages } : {}),
    },
    "trc_provider_attach",
  );
  if (!savedRes.ok) {
    return c.json(savedRes.error, savedRes.error.status === 422 ? 422 : 400);
  }
  const savedMeta = deps.providerHubStore.upsertModelMetadata({
    vendor_key: provider.vendor_key,
    model_id: input.model_id,
    label: input.display_name,
    capability: "tts",
    tts_category: savedRes.value.vendor_category,
    protocol: input.protocol,
    base_url: input.base_url,
    ...(input.supported_languages ? { supported_languages: input.supported_languages } : {}),
    ...(input.voices ? { voices: input.voices } : {}),
    default_voice_map: effectiveVoiceMap,
    tts_billing: input.billing,
    source: "custom",
  });
  return c.json({ capability: "tts", vendor: savedRes.value, model_metadata: savedMeta }, 200);
}

async function handleUpsertProviderAccount(
  c: Context,
  deps: ProviderHubOpsDeps,
): Promise<Response> {
  const parsed = UpsertProviderAccountRequestSchema.safeParse(await parseJsonOrNull(c));
  if (!parsed.success) {
    return c.json(
      {
        error_code: "INVALID_PROVIDER_PAYLOAD",
        message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
      },
      400,
    );
  }
  if (
    isGlobalOnlyVendor({
      vendorKey: parsed.data.vendor_key,
      baseUrl: parsed.data.default_llm_base_url,
    }) &&
    parsed.data.region !== "Global-Region"
  ) {
    return c.json(
      {
        error_code: "INVALID_VENDOR_REGION",
        message:
          "海外厂商（OpenAI / Gemini / Anthropic / ElevenLabs）仅允许配置为「海外通用 (Global-Region)」。",
      },
      400,
    );
  }
  const saved = deps.providerHubStore.upsertProvider(parsed.data);
  const record = deps.providerHubStore.getProviderRecord(saved.id);
  if (record) {
    const trimmedKey = parsed.data.api_key?.trim();
    deps.ttsVendorStore.syncProviderCredentials(record.id, {
      region: record.region,
      ...(trimmedKey ? { apiKey: trimmedKey } : {}),
      ...(parsed.data.app_id !== undefined ? { appId: parsed.data.app_id } : {}),
      ...(parsed.data.group_id !== undefined ? { groupId: parsed.data.group_id } : {}),
    });
    await syncOrchestratorCredentials(deps, record.id, record.region, parsed.data.api_key);
  }
  return c.json({ provider: saved }, 200);
}

async function handleAuditionProviderModel(
  c: Context,
  deps: ProviderHubOpsDeps,
): Promise<Response> {
  const provider = deps.providerHubStore.getProviderRecord(c.req.param("providerId") ?? "");
  if (!provider) {
    return c.json({ ok: false, error_detail: "未找到该厂商凭证" }, 404);
  }
  const parsed = AuditionProviderModelRequestSchema.safeParse(await parseJsonOrNull(c));
  if (!parsed.success) {
    return c.json({ ok: false, error_detail: "试听参数不完整" }, 400);
  }
  const res = await deps.scriptSynthesis.handleAudition(
    {
      mode: "vendor",
      region: resolveConcreteRegion(provider.region),
      protocol: parsed.data.protocol,
      base_url: parsed.data.base_url,
      api_key: provider.api_key,
      ...(provider.app_id ? { app_id: provider.app_id } : {}),
      ...(provider.group_id ? { group_id: provider.group_id } : {}),
      model_id: parsed.data.model_id,
      voice_id: parsed.data.voice_id,
      text: parsed.data.text,
      cache_domain: parsed.data.cache_domain,
      ...(parsed.data.billing ? { billing: parsed.data.billing } : {}),
    },
    "trc_provider_audition",
  );
  if (!res.ok) {
    return c.json(
      { ok: false, error_code: res.error.error_code, error_detail: res.error.message },
      200,
    );
  }
  return c.json(res.value, 200);
}

function persistDiscoveredVoices(
  deps: ProviderHubOpsDeps,
  provider: ProviderAccountRecord,
  params: {
    readonly modelId: string;
    readonly protocol: z.infer<typeof TtsProtocolKindSchema>;
    readonly baseUrl: string;
    readonly voices: readonly { voice_id: string; label: string; lang?: string }[];
  },
): void {
  if (!params.modelId || params.voices.length === 0) {
    return;
  }
  const prior = deps.providerHubStore.findModelMetadata(provider.vendor_key, "tts", params.modelId);
  deps.providerHubStore.upsertModelMetadata({
    vendor_key: provider.vendor_key,
    model_id: params.modelId,
    label: prior?.label ?? params.modelId,
    capability: "tts",
    ...(prior?.tts_category ? { tts_category: prior.tts_category } : {}),
    protocol: params.protocol,
    base_url: params.baseUrl,
    voices: [...params.voices],
    default_voice_map: resolveEffectiveVoiceMap({}, params.voices),
    source: prior?.source === "custom" ? "custom" : "discovered",
  });
}

async function handleDiscoverProviderVoices(
  c: Context,
  deps: ProviderHubOpsDeps,
): Promise<Response> {
  const provider = deps.providerHubStore.getProviderRecord(c.req.param("providerId") ?? "");
  if (!provider) {
    return c.json({ ok: false, supported: false, error_detail: "未找到该厂商凭证" }, 404);
  }
  const parsed = DiscoverProviderVoicesRequestSchema.safeParse(await parseJsonOrNull(c));
  if (!parsed.success) {
    return c.json({ ok: false, supported: false, error_detail: "音色同步参数不完整" }, 400);
  }
  const modelId = parsed.data.model_id?.trim() ?? "";
  const prior = modelId
    ? deps.providerHubStore.findModelMetadata(provider.vendor_key, "tts", modelId)
    : null;
  const effectiveBaseUrl =
    parsed.data.base_url?.trim() || prior?.base_url || provider.default_tts_base_url;
  const outcome = await discoverProviderVoices({
    protocol: parsed.data.protocol,
    region: resolveConcreteRegion(provider.region),
    baseUrl: effectiveBaseUrl,
    apiKey: provider.api_key,
    ...(modelId ? { modelId } : {}),
    timeoutMs: parsed.data.timeout_ms ?? 15_000,
    fetchImpl: deps.fetchImpl,
  });
  const mergedVoices = mergeVoiceLists(outcome.voices, prior?.voices ?? []);
  if (outcome.ok && outcome.voices.length > 0) {
    persistDiscoveredVoices(deps, provider, {
      modelId,
      protocol: parsed.data.protocol,
      baseUrl: effectiveBaseUrl,
      voices: mergedVoices,
    });
  }
  return c.json(
    {
      ok: outcome.ok,
      supported: outcome.supported,
      latency_ms: outcome.latency_ms,
      discovered_count: outcome.voices.length,
      voices: mergedVoices,
      stored_models: deps.providerHubStore.getMergedModelsMetadata(),
      notice: outcome.notice,
      ...(outcome.error_detail ? { error_detail: outcome.error_detail } : {}),
    },
    200,
  );
}

export function registerProviderHubOpsRoutes(app: Hono, deps: ProviderHubOpsDeps): void {
  app.get("/v2/ops/providers/hub", (c) =>
    c.json(
      {
        catalog_vendors: deps.providerHubStore.getCatalogVendors(),
        providers: deps.providerHubStore.listProvidersPublic(),
        stored_models: deps.providerHubStore.getMergedModelsMetadata(),
      },
      200,
    ),
  );

  app.post("/v2/ops/providers", (c) => handleUpsertProviderAccount(c, deps));

  app.delete("/v2/ops/providers/:providerId", async (c) => {
    const providerId = c.req.param("providerId") ?? "";
    const deleted = deps.providerHubStore.deleteProvider(providerId);
    if (!deleted) {
      return c.json({ error_code: "PROVIDER_NOT_FOUND", message: "未找到该厂商凭证" }, 404);
    }
    deps.ttsVendorStore.deleteVendorsForProvider(providerId);
    await deleteOrchestratorProviderModels(deps, providerId);
    return c.json({ deleted: true, provider_id: providerId }, 200);
  });

  app.post("/v2/ops/providers/:providerId/models/discover", (c) =>
    handleDiscoverProviderModels(c, deps),
  );

  app.post("/v2/ops/providers/:providerId/voices/discover", (c) =>
    handleDiscoverProviderVoices(c, deps),
  );

  app.post("/v2/ops/providers/:providerId/models/attach", async (c) => {
    const provider = deps.providerHubStore.getProviderRecord(c.req.param("providerId") ?? "");
    if (!provider) {
      return c.json({ error_code: "PROVIDER_NOT_FOUND", message: "未找到该厂商凭证" }, 404);
    }
    const parsed = AttachProviderModelRequestSchema.safeParse(await parseJsonOrNull(c));
    if (!parsed.success) {
      return c.json(
        {
          error_code: "INVALID_ATTACH_MODEL_PAYLOAD",
          message: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "),
        },
        400,
      );
    }
    return parsed.data.capability === "llm"
      ? handleAttachLlmModel(c, deps, provider, parsed.data)
      : handleAttachTtsModel(c, deps, provider, parsed.data);
  });

  app.post("/v2/ops/providers/:providerId/models/probe", async (c) => {
    const provider = deps.providerHubStore.getProviderRecord(c.req.param("providerId") ?? "");
    if (!provider) {
      return c.json({ ok: false, error_detail: "未找到该厂商凭证" }, 404);
    }
    const parsed = ProbeProviderModelRequestSchema.safeParse(await parseJsonOrNull(c));
    if (!parsed.success) {
      return c.json({ ok: false, error_detail: "模型探测参数不完整" }, 400);
    }
    const cleanBase = deps.orchestratorUrl.replace(/\/+$/, "");
    const upstream = await deps.fetchImpl(`${cleanBase}/internal/v2/vendors/llm/probe`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        region: provider.region,
        preset_vendor_key: provider.vendor_key,
        protocol: parsed.data.protocol,
        base_url: parsed.data.base_url,
        api_key: provider.api_key,
        model_id: parsed.data.model_id,
        timeout_ms: parsed.data.timeout_ms,
        ...(parsed.data.billing ? { billing: parsed.data.billing } : {}),
        ...(parsed.data.inference_params ? { inference_params: parsed.data.inference_params } : {}),
      }),
    });
    return c.json((await upstream.json()) as Record<string, unknown>, upstream.ok ? 200 : 502);
  });

  app.post("/v2/ops/providers/:providerId/models/audition", (c) =>
    handleAuditionProviderModel(c, deps),
  );
}
