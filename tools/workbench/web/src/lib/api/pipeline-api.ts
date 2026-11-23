import { asNumber, asRecord } from "@/lib/api-normalizers";
import {
  parseErrorFromResponse,
  requestJson,
  requestSignedJson,
  resolveAccountSessionHeaders,
} from "@/lib/api/core";
import type {
  CanonicalUnit,
  CleaningTestResponse,
  DirectorBatchSession,
  DirectorPrefs,
  GeneratedScriptResponse,
  LanguagePrefs,
  LlmInferenceParams,
  PostCacheAssociationsResponse,
  PromptEvolutionResponse,
  PromptsStoreResponse,
  RawInputUnitItem,
  RegionCode,
  ResumeCursor,
  ScriptLine,
  SynthesizeScriptResponse,
  TextCachePolicyResponse,
  TranslationTestResponse,
  UpdateTextCachePolicyResponse,
  VideoChapterDescriptor,
  WorkbenchUserAccount,
} from "@/types/workbench";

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
  post_id?: string;
  region_code: RegionCode;
  vendor_id?: string;
  source_lang: string;
  target_lang: string;
  items: Array<{ unit_id: string; clean_text: string }>;
  custom_system_prompt?: string;
  inference_params?: LlmInferenceParams;
  use_cache?: boolean;
  force_refresh?: boolean;
}): Promise<TranslationTestResponse> {
  return requestJson<TranslationTestResponse>("/v2/ops/orchestrator/testing/translate", {
    method: "POST",
    body: JSON.stringify(payload),
  });
}

export async function apiFetchTextCachePolicy(): Promise<TextCachePolicyResponse> {
  return requestJson<TextCachePolicyResponse>("/v2/ops/orchestrator/cache/policy");
}

export async function apiUpdateTextCachePolicy(payload: {
  translation_ttl_hours?: number;
  script_ttl_hours?: number;
}): Promise<UpdateTextCachePolicyResponse> {
  return requestJson<UpdateTextCachePolicyResponse>("/v2/ops/orchestrator/cache/policy", {
    method: "PUT",
    body: JSON.stringify(payload),
  });
}

export async function apiFetchPostCacheAssociations(
  postId: string,
  targetLang: string,
): Promise<PostCacheAssociationsResponse> {
  const query = new URLSearchParams({ target_lang: targetLang }).toString();
  return requestJson<PostCacheAssociationsResponse>(
    `/v2/ops/orchestrator/posts/${encodeURIComponent(postId)}/associations?${query}`,
  );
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
    use_cache?: boolean;
    force_refresh?: boolean;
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
