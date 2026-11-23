import {
  asBoolean,
  asNumber,
  asRecord,
  asString,
  normalizeUserAccount,
} from "@/lib/api-normalizers";
import { buildSignedBffHeaders, signFallbackBearerToken } from "@/lib/crypto-signer";
import {
  normalizeBaselineSuiteResponse,
  normalizeDashboardAnalytics,
  normalizeTestRunRecord,
} from "@/lib/report-normalizers";
import type {
  BaselineSuiteResponse,
  CacheDomain,
  CanonicalUnit,
  CleaningTestResponse,
  DashboardAnalyticsResponse,
  DirectorBatchSession,
  DirectorPrefs,
  GateCheckItem,
  GateVerdict,
  GeneratedScriptResponse,
  LanguagePrefs,
  LlmBillingConfig,
  LlmCatalogPreset,
  LlmInferenceParams,
  LlmProbeResult,
  LlmVendorInstance,
  MacosNativeStatus,
  MountedTaskConfig,
  PromptEvolutionResponse,
  PromptsStoreResponse,
  PublicAudioCacheStats,
  RawInputUnitItem,
  RegionCode,
  ResumeCursor,
  RouteSimulationResponse,
  RoutingPolicyConfig,
  ScriptLine,
  SubscriptionTier,
  SynthesizeScriptResponse,
  TestRunKind,
  TestRunMetrics,
  TestRunRecord,
  TestRunVendorSummary,
  TranslationTestResponse,
  TtsAuditionResponse,
  TtsBillingConfig,
  TtsCatalogPreset,
  TtsVendorCategory,
  TtsVendorInstance,
  UserIosPrefs,
  UserPostRecord,
  UserPostScriptLine,
  UserWorkspacePolicy,
  UserWorkspacePolicyUpdateResult,
  UserWorkspaceResponse,
  VideoChapterDescriptor,
  WorkbenchUserAccount,
} from "@/types/workbench";

export class WorkbenchApiError extends Error {
  public readonly httpStatus: number;
  public readonly errorCode: string;
  public readonly traceId: string;

  constructor(httpStatus: number, errorCode: string, message: string, traceId = "") {
    super(message);
    this.name = "WorkbenchApiError";
    this.httpStatus = httpStatus;
    this.errorCode = errorCode;
    this.traceId = traceId;
  }
}

function extractDetailString(detail: unknown): string {
  if (typeof detail === "string") {
    return detail;
  }
  if (Array.isArray(detail)) {
    return detail
      .map((item) => {
        const rec = asRecord(item);
        const loc = Array.isArray(rec.loc) ? rec.loc.join(".") : "";
        const msg = asString(rec.msg, JSON.stringify(item));
        return loc ? `${loc}: ${msg}` : msg;
      })
      .join("; ");
  }
  return "";
}

async function parseErrorFromResponse(resp: Response): Promise<WorkbenchApiError> {
  let errorCode = `HTTP_${resp.status}`;
  let message = `HTTP ${resp.status} ${resp.statusText}`;
  let traceId = "";
  try {
    const body = asRecord(await resp.json());
    errorCode = asString(body.error_code || body.code, errorCode);
    const detail = extractDetailString(body.detail);
    message = asString(body.message || body.error_detail || detail, message);
    traceId = asString(body.trace_id, "");
  } catch {
    // non-json error response
  }
  return new WorkbenchApiError(resp.status, errorCode, message, traceId);
}

async function requestJson<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(init.headers as Record<string, string> | undefined),
  };
  if (init.body && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  const resp = await fetch(path, { ...init, headers });
  if (!resp.ok) {
    throw await parseErrorFromResponse(resp);
  }
  return (await resp.json()) as T;
}

export async function resolveAccountSessionHeaders(params: {
  account: WorkbenchUserAccount;
  method: string;
  pathWithQuery: string;
  rawBodyText: string;
  regionOverride?: RegionCode;
}): Promise<Record<string, string>> {
  const effectiveRegion = params.regionOverride ?? params.account.homeRegion;
  const accessToken =
    params.account.session?.accessToken ||
    (await signFallbackBearerToken({
      accountId: params.account.accountId,
      homeRegion: params.account.homeRegion,
      subscriptionTier: params.account.subscriptionTier,
    }));

  return buildSignedBffHeaders({
    method: params.method,
    pathWithQuery: params.pathWithQuery,
    regionCode: effectiveRegion,
    rawBodyText: params.rawBodyText,
    accessToken,
    hmacSigningKey: params.account.session?.hmacSigningKey,
  });
}

export async function requestSignedJson<T>(params: {
  account: WorkbenchUserAccount;
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  path: string;
  payload?: unknown;
  regionOverride?: RegionCode;
}): Promise<{ status: number; data: T; latencyMs: number }> {
  const rawBodyText = params.payload !== undefined ? JSON.stringify(params.payload) : "";
  const signedHeaders = await resolveAccountSessionHeaders({
    account: params.account,
    method: params.method,
    pathWithQuery: params.path,
    rawBodyText,
    regionOverride: params.regionOverride,
  });
  const startedMs = performance.now();
  const resp = await fetch(params.path, {
    method: params.method,
    headers: signedHeaders,
    ...(rawBodyText.length > 0 ? { body: rawBodyText } : {}),
  });
  const latencyMs = Math.max(1, Math.round(performance.now() - startedMs));
  if (!resp.ok) {
    throw await parseErrorFromResponse(resp);
  }
  const data = (await resp.json()) as T;
  return { status: resp.status, data, latencyMs };
}

export interface ServiceHealthStatus {
  bffOk: boolean;
  orchestratorOk: boolean;
  checkedAtMs: number;
  detailMessage: string;
}

export async function probeServicesHealth(): Promise<ServiceHealthStatus> {
  let bffOk = false;
  let orchestratorOk = false;
  const notes: string[] = [];
  try {
    const bffResp = await fetch("/healthz");
    bffOk = bffResp.ok;
    if (!bffOk) {
      notes.push(`BFF HTTP ${bffResp.status}`);
    }
  } catch {
    notes.push("BFF(8787) 未启动");
  }
  if (bffOk) {
    try {
      const orchResp = await fetch("/v2/ops/orchestrator/healthz");
      orchestratorOk = orchResp.ok;
      if (!orchestratorOk) {
        notes.push(`Orchestrator HTTP ${orchResp.status}`);
      }
    } catch {
      notes.push("Orchestrator(8788) 未连通");
    }
  }
  return {
    bffOk,
    orchestratorOk,
    checkedAtMs: Date.now(),
    detailMessage: notes.join(" · "),
  };
}

export async function apiLoginAccount(
  email: string,
  password: string,
): Promise<WorkbenchUserAccount> {
  const raw = await requestJson<Record<string, unknown>>("/v2/auth/login", {
    method: "POST",
    body: JSON.stringify({ email, password }),
  });
  return normalizeUserAccount(raw.user ?? raw, raw.session);
}

export async function apiLogoutAccount(
  accountId: string,
): Promise<{ logged_out: boolean; account_id: string | null }> {
  const raw = await requestJson<Record<string, unknown>>("/v2/auth/logout", {
    method: "POST",
    body: JSON.stringify({ account_id: accountId }),
  });
  return {
    logged_out: asBoolean(raw.logged_out, true),
    account_id: typeof raw.account_id === "string" ? raw.account_id : accountId,
  };
}

export async function apiRegisterAccount(input: {
  email: string;
  username: string;
  password: string;
  home_region: RegionCode;
  subscription_tier: SubscriptionTier;
}): Promise<WorkbenchUserAccount> {
  const raw = await requestJson<Record<string, unknown>>("/v2/auth/register", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return normalizeUserAccount(raw.user ?? raw, raw.session);
}

export async function apiBatchSeedAccounts(
  users: Array<{
    email: string;
    username: string;
    home_region: RegionCode;
    subscription_tier: SubscriptionTier;
  }>,
): Promise<WorkbenchUserAccount[]> {
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/users/batch-seed", {
    method: "POST",
    body: JSON.stringify({ users }),
  });
  const list = Array.isArray(raw.users) ? raw.users : [];
  return list.map((item) => normalizeUserAccount(item));
}

export async function apiListUsers(): Promise<WorkbenchUserAccount[]> {
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/users");
  const list = Array.isArray(raw.users) ? raw.users : [];
  return list.map((item) => normalizeUserAccount(item));
}

export async function apiUpdateUser(
  accountId: string,
  patch: {
    home_region?: RegionCode;
    subscription_tier?: SubscriptionTier;
    ios_prefs?: UserIosPrefs;
    mounted_task?: MountedTaskConfig;
    set_remaining_quota_ms?: number;
    reset_daily_calls?: boolean;
  },
): Promise<WorkbenchUserAccount> {
  const raw = await requestJson<Record<string, unknown>>(
    `/v2/ops/users/${encodeURIComponent(accountId)}`,
    {
      method: "PATCH",
      body: JSON.stringify(patch),
    },
  );
  return normalizeUserAccount(raw.user ?? raw, raw.session);
}

export async function apiDeleteUser(
  accountId: string,
): Promise<{ deleted: boolean; account_id: string }> {
  const raw = await requestJson<Record<string, unknown>>(
    `/v2/ops/users/${encodeURIComponent(accountId)}`,
    {
      method: "DELETE",
    },
  );
  return {
    deleted: asBoolean(raw.deleted, true),
    account_id: asString(raw.account_id, accountId),
  };
}

export async function apiEraseAccount(
  account: WorkbenchUserAccount,
): Promise<Record<string, unknown>> {
  const res = await requestSignedJson<Record<string, unknown>>({
    account,
    method: "DELETE",
    path: "/v2/account/erasure",
  });
  return res.data;
}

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
  preset_vendor_key: string;
  display_name: string;
  region: RegionCode;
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
  preset_vendor_key: string;
  vendor_category: TtsVendorCategory;
  display_name: string;
  region: RegionCode;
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

export async function apiRunCleaningTest(payload: {
  raw_items: RawInputUnitItem[];
  tau_lineage: number;
}): Promise<CleaningTestResponse> {
  return requestJson<CleaningTestResponse>("/v2/ops/orchestrator/testing/clean", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function apiRunTranslationTest(payload: {
  region_code: RegionCode;
  vendor_id?: string;
  source_lang: string;
  target_lang: string;
  items: Array<{ unit_id: string; clean_text: string }>;
  custom_system_prompt?: string;
  inference_params?: LlmInferenceParams;
}): Promise<TranslationTestResponse> {
  return requestJson<TranslationTestResponse>("/v2/ops/orchestrator/testing/translate", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function apiFetchPromptsStore(): Promise<PromptsStoreResponse> {
  return requestJson<PromptsStoreResponse>("/v2/ops/orchestrator/prompts");
}

export async function apiMutatePromptsStore(payload: {
  target: "director" | "translator";
  action: "create" | "activate";
  version_id?: string;
  label?: string;
  system_prompt_body?: string;
  change_summary?: string;
  activate?: boolean;
}): Promise<PromptsStoreResponse> {
  return requestJson<PromptsStoreResponse>("/v2/ops/orchestrator/prompts", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function apiDeletePromptVersion(
  target: "director" | "translator",
  versionId: string,
): Promise<PromptsStoreResponse> {
  return requestJson<PromptsStoreResponse>(
    `/v2/ops/orchestrator/prompts/${target}/${encodeURIComponent(versionId)}`,
    {
      method: "DELETE",
    },
  );
}

export async function apiSavePromptBenchmark(payload: {
  case_id?: string;
  title: string;
  post_id: string;
  units: CanonicalUnit[];
  reference_script: ScriptLine[];
  human_score: number;
  notes: string;
}): Promise<PromptsStoreResponse> {
  await requestJson<Record<string, unknown>>("/v2/ops/orchestrator/prompts/benchmarks", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return apiFetchPromptsStore();
}

export async function apiDeletePromptBenchmark(caseId: string): Promise<PromptsStoreResponse> {
  await requestJson<Record<string, unknown>>(
    `/v2/ops/orchestrator/prompts/benchmarks/${encodeURIComponent(caseId)}`,
    {
      method: "DELETE",
    },
  );
  return apiFetchPromptsStore();
}

export async function apiCreateDirectorSession(payload: {
  post_id: string;
  source_domain: string;
  detected_source_lang?: string;
  initial_units?: Array<RawInputUnitItem | CanonicalUnit>;
  tau_lineage?: number;
}): Promise<DirectorBatchSession> {
  const raw = await requestJson<{ session: DirectorBatchSession }>(
    "/v2/ops/orchestrator/director/sessions",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  return raw.session;
}

export async function apiDeleteDirectorSession(sessionId: string): Promise<void> {
  await requestJson(`/v2/ops/orchestrator/director/sessions/${encodeURIComponent(sessionId)}`, {
    method: "DELETE",
  });
}

export async function apiAppendDirectorBatch(
  sessionId: string,
  payload: { raw_items: RawInputUnitItem[]; tau_lineage: number },
): Promise<{ session: DirectorBatchSession; added_count: number }> {
  const raw = await requestJson<Record<string, unknown>>(
    `/v2/ops/orchestrator/director/sessions/${encodeURIComponent(sessionId)}/batches`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  return {
    session: (raw.session ?? raw) as DirectorBatchSession,
    added_count: asNumber(raw.added_count ?? raw.added_units, payload.raw_items.length),
  };
}

export async function apiGenerateReadingScript(
  sessionId: string,
  payload: {
    region_code: RegionCode;
    vendor_id?: string;
    target_lang: string;
    passthrough_langs: string[];
    per_post_override: string;
    director_prefs: DirectorPrefs;
    prompt_version_id?: string;
    system_prompt_override?: string;
    inference_params_override?: LlmInferenceParams;
  },
): Promise<GeneratedScriptResponse> {
  return requestJson<GeneratedScriptResponse>(
    `/v2/ops/orchestrator/director/sessions/${encodeURIComponent(sessionId)}/generate-script`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
}

export async function apiEvolveDirectorPrompt(payload: {
  region_code: RegionCode;
  vendor_id?: string;
  current_system_prompt: string;
  current_inference_params: LlmInferenceParams;
  original_lines: ScriptLine[];
  revised_lines: ScriptLine[];
  human_score: number;
  critique_notes: string;
}): Promise<PromptEvolutionResponse> {
  return requestJson<PromptEvolutionResponse>("/v2/ops/orchestrator/director/evolve-prompt", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function apiSynthesizeScript(
  account: WorkbenchUserAccount,
  payload: {
    post_id: string;
    source_domain: string;
    client_cache_domain: "PUBLIC" | "PRIVATE";
    target_lang: string;
    tts_mode: "auto_route" | "vendor" | "macos";
    vendor_id?: string;
    voice_override?: string;
    lines: ScriptLine[];
  },
  regionOverride?: RegionCode,
): Promise<{ data: SynthesizeScriptResponse; latencyMs: number }> {
  const res = await requestSignedJson<SynthesizeScriptResponse>({
    account,
    method: "POST",
    path: "/v2/ops/tts/synthesize-script",
    payload,
    regionOverride,
  });
  return { data: res.data, latencyMs: res.latencyMs };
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

export interface SseOrchestrateSummary {
  httpStatus: number;
  latencyMs: number;
  utteranceCount: number;
  billedDurationMs: number;
  remainingQuotaMs: number | null;
  handoverTriggered: boolean;
  errorCode: string | null;
}

function parseSseDataBlocks(sseText: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const line of sseText.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) {
      continue;
    }
    const jsonPart = trimmed.slice(5).trim();
    if (!jsonPart) {
      continue;
    }
    try {
      events.push(asRecord(JSON.parse(jsonPart)));
    } catch {
      // ignore non-json comment frames
    }
  }
  return events;
}

export async function apiExecuteSignedOrchestrateSse(params: {
  account: WorkbenchUserAccount;
  postId: string;
  sourceDomain: string;
  clientCacheDomain: "PUBLIC" | "PRIVATE";
  languagePrefs: LanguagePrefs;
  directorPrefs: DirectorPrefs;
  videoChapter: VideoChapterDescriptor;
  resumeCursor?: ResumeCursor;
  units: CanonicalUnit[];
  signal?: AbortSignal;
}): Promise<SseOrchestrateSummary> {
  const payload: Record<string, unknown> = {
    post_id: params.postId,
    source_domain: params.sourceDomain,
    client_cache_domain: params.clientCacheDomain,
    language_prefs: params.languagePrefs,
    director_prefs: params.directorPrefs,
    video_chapter: params.videoChapter,
    units: params.units,
  };
  if (params.resumeCursor?.ephemeral_task_id) {
    payload.resume_cursor = params.resumeCursor;
  }
  const rawBodyText = JSON.stringify(payload);
  const headers = await resolveAccountSessionHeaders({
    account: params.account,
    method: "POST",
    pathWithQuery: "/v2/streams/orchestrate",
    rawBodyText,
  });

  const startedMs = performance.now();
  const resp = await fetch("/v2/streams/orchestrate", {
    method: "POST",
    headers,
    body: rawBodyText,
    signal: params.signal,
  });
  if (!resp.ok) {
    const latencyMs = Math.max(1, Math.round(performance.now() - startedMs));
    const err = await parseErrorFromResponse(resp);
    return {
      httpStatus: resp.status,
      latencyMs,
      utteranceCount: 0,
      billedDurationMs: 0,
      remainingQuotaMs: null,
      handoverTriggered: false,
      errorCode: err.errorCode,
    };
  }
  const sseText = await resp.text();
  const latencyMs = Math.max(1, Math.round(performance.now() - startedMs));
  const events = parseSseDataBlocks(sseText);
  let utteranceCount = 0;
  let billedDurationMs = 0;
  let remainingQuotaMs: number | null = null;
  let handoverTriggered = false;

  for (const ev of events) {
    if (ev.event === "utterance_ready") {
      utteranceCount += 1;
    } else if (ev.event === "metering_checkpoint") {
      billedDurationMs = asNumber(ev.billed_standard_duration_ms, billedDurationMs);
      remainingQuotaMs = asNumber(ev.remaining_quota_ms, 0);
    } else if (ev.event === "quota_exhausted_handover") {
      handoverTriggered = true;
      remainingQuotaMs = 0;
    }
  }

  return {
    httpStatus: resp.status,
    latencyMs,
    utteranceCount,
    billedDurationMs,
    remainingQuotaMs,
    handoverTriggered,
    errorCode: null,
  };
}

export interface CreateReportRunInput {
  run_id?: string;
  created_at_ms?: number;
  run_kind: TestRunKind;
  title: string;
  actor_account_id: string;
  region_code: RegionCode;
  subscription_tier: SubscriptionTier;
  post_id: string;
  vendor_summary: TestRunVendorSummary;
  gate_status: GateVerdict;
  summary_note: string;
  gate_checks: GateCheckItem[];
  metrics: TestRunMetrics;
}

export async function apiListReportRuns(params?: {
  kind?: TestRunKind;
  actorAccountId?: string;
  limit?: number;
}): Promise<TestRunRecord[]> {
  const search = new URLSearchParams();
  if (params?.kind) {
    search.set("kind", params.kind);
  }
  if (params?.actorAccountId) {
    search.set("actor_account_id", params.actorAccountId);
  }
  if (typeof params?.limit === "number" && params.limit > 0) {
    search.set("limit", String(params.limit));
  }
  const qs = search.toString();
  const path = qs ? `/v2/ops/reports/runs?${qs}` : "/v2/ops/reports/runs";
  const raw = await requestJson<Record<string, unknown>>(path);
  const runs = Array.isArray(raw.runs) ? raw.runs : [];
  return runs.map(normalizeTestRunRecord);
}

export async function apiCreateReportRun(payload: CreateReportRunInput): Promise<TestRunRecord> {
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/reports/runs", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  return normalizeTestRunRecord(raw.run ?? raw);
}

export async function apiDeleteReportRun(runId: string): Promise<void> {
  await requestJson(`/v2/ops/reports/runs/${encodeURIComponent(runId)}`, {
    method: "DELETE",
  });
}

export async function apiClearReportRuns(params?: {
  actorAccountId?: string;
}): Promise<{ cleared_count: number }> {
  const path = params?.actorAccountId
    ? `/v2/ops/reports/runs?actor_account_id=${encodeURIComponent(params.actorAccountId)}`
    : "/v2/ops/reports/runs";
  const raw = await requestJson<Record<string, unknown>>(path, {
    method: "DELETE",
  });
  return { cleared_count: asNumber(raw.cleared_count, 0) };
}

export async function apiFetchDashboardAnalytics(): Promise<DashboardAnalyticsResponse> {
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/reports/dashboard");
  return normalizeDashboardAnalytics(raw);
}

export async function apiRunSecurityRedlinesSuite(options?: {
  actorAccountId?: string;
}): Promise<TestRunRecord> {
  const body = options?.actorAccountId ? { actor_account_id: options.actorAccountId } : {};
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/testing/redlines-run", {
    method: "POST",
    body: JSON.stringify(body),
  });
  return normalizeTestRunRecord(raw.run ?? raw);
}

export async function apiRunBaselineSuite(options?: {
  actorAccountId?: string;
}): Promise<BaselineSuiteResponse> {
  const body = options?.actorAccountId ? { actor_account_id: options.actorAccountId } : {};
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/testing/baseline-suite", {
    method: "POST",
    body: JSON.stringify(body),
  });
  return normalizeBaselineSuiteResponse(raw);
}

export async function apiFetchUserWorkspace(accountId: string): Promise<UserWorkspaceResponse> {
  const raw = await requestJson<Record<string, unknown>>(
    `/v2/ops/users/${encodeURIComponent(accountId)}/workspace`,
  );
  const posts = Array.isArray(raw.posts) ? (raw.posts as UserPostRecord[]) : [];
  return {
    account_id: asString(raw.account_id, accountId),
    retention_hours: asNumber(raw.retention_hours, 168),
    posts,
  };
}

export async function apiFetchUserWorkspacePolicy(): Promise<UserWorkspacePolicy> {
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/users/workspace-policy");
  return {
    retention_hours: asNumber(raw.retention_hours, 168),
    default_retention_hours: asNumber(raw.default_retention_hours, 168),
    updated_at_ms: asNumber(raw.updated_at_ms, Date.now()),
  };
}

export async function apiUpdateUserWorkspacePolicy(
  retentionHours: number,
): Promise<UserWorkspacePolicyUpdateResult> {
  const raw = await requestJson<Record<string, unknown>>("/v2/ops/users/workspace-policy", {
    method: "PUT",
    body: JSON.stringify({ retention_hours: retentionHours }),
  });
  return {
    retention_hours: asNumber(raw.retention_hours, retentionHours),
    default_retention_hours: asNumber(raw.default_retention_hours, 168),
    updated_at_ms: asNumber(raw.updated_at_ms, Date.now()),
    pruned_expired_posts: asNumber(raw.pruned_expired_posts, 0),
  };
}

export async function apiAddUserPostLink(
  accountId: string,
  payload: {
    source_url: string;
    title?: string;
    cache_domain?: CacheDomain;
  },
): Promise<UserPostRecord> {
  const raw = await requestJson<{ post: UserPostRecord }>(
    `/v2/ops/users/${encodeURIComponent(accountId)}/posts`,
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
  );
  return raw.post;
}

export async function apiSaveUserPostScript(
  accountId: string,
  postId: string,
  payload: {
    title?: string;
    source_url?: string;
    source_domain?: string;
    cache_domain?: CacheDomain;
    lines: readonly UserPostScriptLine[];
  },
): Promise<UserPostRecord> {
  const raw = await requestJson<{ post: UserPostRecord }>(
    `/v2/ops/users/${encodeURIComponent(accountId)}/posts/${encodeURIComponent(postId)}/script`,
    {
      method: "PUT",
      body: JSON.stringify(payload),
    },
  );
  return raw.post;
}

export async function apiDeleteUserPost(accountId: string, postId: string): Promise<void> {
  await requestJson(
    `/v2/ops/users/${encodeURIComponent(accountId)}/posts/${encodeURIComponent(postId)}`,
    { method: "DELETE" },
  );
}

export async function apiParseUserPost(
  accountId: string,
  postId: string,
  options?: { rawContent?: string },
): Promise<UserPostRecord> {
  const body = options?.rawContent ? { raw_content: options.rawContent } : {};
  const raw = await requestJson<{ post: UserPostRecord }>(
    `/v2/ops/users/${encodeURIComponent(accountId)}/posts/${encodeURIComponent(postId)}/parse`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
  return raw.post;
}

export async function apiClearUserPostParsed(
  accountId: string,
  postId: string,
): Promise<UserPostRecord> {
  const raw = await requestJson<{ post: UserPostRecord }>(
    `/v2/ops/users/${encodeURIComponent(accountId)}/posts/${encodeURIComponent(postId)}/parsed`,
    { method: "DELETE" },
  );
  return raw.post;
}

export function buildUserAudioSliceUrl(accountId: string, audioFileKey: string): string {
  return `/v2/ops/users/${encodeURIComponent(accountId)}/audio/${encodeURIComponent(audioFileKey)}`;
}
