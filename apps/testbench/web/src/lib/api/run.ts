import type {
  AsrDiffHunkDto,
  EvidenceLevel,
  InspectRunReportDto,
  PipelineStage,
  RegionCode,
  TestbenchRole,
} from "../testbench-types.ts";

let currentActiveRole: TestbenchRole = "tb-dev";

export function setActiveTestbenchRole(role: TestbenchRole): void {
  currentActiveRole = role;
}

export function getActiveTestbenchRole(): TestbenchRole {
  return currentActiveRole;
}

export function buildTestbenchHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "x-tb-role": currentActiveRole,
    ...extra,
  };
}

export type TierCode = "FREE" | "PLUS" | "PRO";
export type DensityTier = "BRIEF" | "STANDARD" | "DEEP";
export type PlaybackStyle =
  | "SOLO_RADIO"
  | "ROUNDTABLE"
  | "FIRESIDE"
  | "RAPID_FIRE"
  | "CROWDSOURCED_LIST";
export type TargetLanguageCode = "zh-CN" | "zh-TW" | "en-US" | "ja-JP" | "ko-KR";
export type PerPostOverride = "AUTO" | "TRANSLATED_ONLY" | "ORIGINAL_AUDIO";
export type TestbenchRunMode = "inspect" | "e2e" | "suite" | "account_scenario" | "deletion";
export type RunStatus =
  | "queued"
  | "running"
  | "completed"
  | "stopped_at_step"
  | "blocked"
  | "failed"
  | "aborted"
  | "budget_exceeded";

export type TestbenchGateId =
  | "G1"
  | "G2"
  | "G3"
  | "G4"
  | "G5"
  | "G6"
  | "G7"
  | "G8"
  | "G9"
  | "G10"
  | "G11"
  | "G12"
  | "G13"
  | "G14"
  | "G15"
  | "G16";

export type GateConclusion = "pass" | "fail" | "incomplete" | "waived" | "skipped";

export type FixtureCategory =
  | "public"
  | "login_required"
  | "cross_lang"
  | "adversarial"
  | "reply_tree"
  | "cn_violation"
  | "quota"
  | "billing"
  | "site_snapshots"
  | "failover"
  | "deletion"
  | "samples"
  | "repro";

export type FixtureSourceKind = "synthetic" | "public_verified" | "user_repro";

export interface TestbenchRunRecord {
  readonly run_id: string;
  readonly run_kind: TestbenchRunMode;
  readonly env_mode: "local" | "staging";
  readonly region_code: RegionCode;
  readonly evidence_mode: EvidenceLevel;
  readonly suite_run_id: string | null;
  readonly fixture_id: string | null;
  readonly stop_at_step: string | null;
  readonly git_sha: string;
  readonly config_version: string;
  readonly status: RunStatus;
  readonly ephemeral_task_id: string;
  readonly started_at_epoch_ms: number;
  readonly finished_at_epoch_ms: number | null;
  readonly duration_ms: number;
  readonly cost_micros: number;
  readonly retention_expires_at_epoch_ms: number;
}

export interface TestbenchGateDiffItem {
  readonly gate_id: TestbenchGateId;
  readonly baseline_conclusion: GateConclusion;
  readonly candidate_conclusion: GateConclusion;
  readonly baseline_metric_value: number;
  readonly candidate_metric_value: number;
}

export interface TestbenchCompareResult {
  readonly compare_id: string;
  readonly kind: "run" | "suite";
  readonly baseline_id: string;
  readonly candidate_id: string;
  readonly latency_p50_delta_ms: number;
  readonly latency_p95_delta_ms: number;
  readonly cost_delta_micros: number;
  readonly gate_diffs: readonly TestbenchGateDiffItem[];
  readonly utterance_diff_count: number;
  readonly markdown_report: string;
}

export interface BaselineRecord {
  readonly baseline_id: string;
  readonly region_code: RegionCode;
  readonly git_sha: string;
  readonly config_version: string;
  readonly active: boolean;
  readonly ttfa_p95_ms: number;
  readonly cost_per_min_micros: number;
  readonly activated_at_epoch_ms: number;
}

export interface TestbenchFixtureSummary {
  readonly fixture_id: string;
  readonly category: FixtureCategory;
  readonly source_kind: FixtureSourceKind;
  readonly region_codes: readonly RegionCode[];
  readonly tags: readonly string[];
  readonly git_ref_sha: string;
  readonly has_expected_result: boolean;
  readonly expires_at_epoch_ms: number | null;
  readonly origin_ticket_id: string | null;
  readonly prod_repro_verified: boolean;
  readonly read_only: true;
}

export interface RunOverrideConfig {
  readonly regionCode: RegionCode;
  readonly tierCode: TierCode;
  readonly densityTier: DensityTier;
  readonly playbackStyle: PlaybackStyle;
  readonly targetLang: TargetLanguageCode;
  readonly exemptLangs: readonly TargetLanguageCode[];
  readonly readMode: PerPostOverride;
  readonly opMustRead: boolean;
  readonly pitfallBoost: boolean;
  readonly filterLowInfo: boolean;
  readonly promptVersion: string;
  readonly vendorCombo: string;
  readonly voiceTableVersion: string;
  readonly evidenceMode: EvidenceLevel;
}

export interface RunStepDetailDto {
  readonly step_id: string;
  readonly step_name: string;
  readonly seq: number;
  readonly status: string;
  readonly duration_ms: number;
  readonly provider_id: string | null;
  readonly model_id: string | null;
  readonly cost_micros: number;
  readonly input_summary: Readonly<Record<string, unknown>>;
  readonly output_summary: Readonly<Record<string, unknown>>;
  readonly error_code: string | null;
  readonly error_message: string | null;
}

export interface TimelineVendorSpanDto {
  readonly span_id: string;
  readonly vendor_id: string;
  readonly model_id: string;
  readonly task_kind: string;
  readonly offset_ms: number;
  readonly duration_ms: number;
  readonly cost_micros: number;
  readonly event_kind: "normal" | "failover" | "retry" | "circuit_open";
  readonly detail: string;
}

export interface ScriptUnitRowDto {
  readonly seq: number;
  readonly unit_id: string;
  readonly author_id: string;
  readonly speaker_role: string;
  readonly voice_slot: string;
  readonly utterance_kind:
    | "HOST_TRANSITION"
    | "SAME_LANG_VERBATIM"
    | "CROSS_LANG_TRANSLATED"
    | "MEDIA_NOTICE";
  readonly emotion: string;
  readonly pause_before_ms: number;
  readonly display_text: string;
  readonly text_sha256: string;
  readonly client_text_sha256: string;
  readonly hash_matched: boolean;
}

export interface TranslationCheckItemDto {
  readonly unit_id: string;
  readonly original_text: string;
  readonly translated_text: string;
  readonly entities_preserved: boolean;
  readonly numbers_preserved: boolean;
  readonly polarity_preserved: boolean;
  readonly contact_leak_detected: boolean;
  readonly verdict: "passed" | "retried" | "rejected" | "dropped";
  readonly action_note: string;
}

export interface TransitionEntityAnchorDto {
  readonly slot_name: string;
  readonly entity_text: string;
  readonly target_unit_id: string;
}

export interface TransitionProvenanceItemDto {
  readonly transition_id: string;
  readonly template_id: string;
  readonly rendered_text: string;
  readonly anchors: readonly TransitionEntityAnchorDto[];
}

export interface SourceUnitPreviewDto {
  readonly unit_id: string;
  readonly author_id: string;
  readonly clean_text: string;
  readonly text_sha256: string;
}

export interface VoiceSequenceSlotDto {
  readonly seq: number;
  readonly author_id: string;
  readonly speaker_label: string;
  readonly voice_slot: string;
}

export interface AudioSegmentItemDto {
  readonly segment_id: string;
  readonly seq: number;
  readonly speaker_label: string;
  readonly voice_slot: string;
  readonly signed_url: string;
  readonly duration_ms: number;
  readonly pause_before_ms: number;
  readonly lufs: number;
  readonly true_peak_dbtp: number;
  readonly implicit_disclosure_detected: boolean;
  readonly watermark_detected: boolean;
  readonly tts_text: string;
  readonly asr_text: string;
  readonly cer: number;
  readonly diff_hunks: readonly AsrDiffHunkDto[];
}

export interface ExplicitDisclosureStatusDto {
  readonly present: boolean;
  readonly position_rule: string;
  readonly offset_ms: number;
  readonly compliant: boolean;
}

export interface RunDetailDto {
  readonly run_id: string;
  readonly run_kind: TestbenchRunMode;
  readonly region_code: RegionCode;
  readonly evidence_mode: EvidenceLevel;
  readonly status: RunStatus | string;
  readonly git_sha: string;
  readonly config_version: string;
  readonly fixture_id: string | null;
  readonly stop_at_step: PipelineStage | null;
  readonly total_duration_ms: number;
  readonly ttfa_ms: number;
  readonly cost_micros: number;
  readonly budget_cap_micros: number;
  readonly inspect_report: InspectRunReportDto;
  readonly steps: readonly RunStepDetailDto[];
  readonly vendor_spans: readonly TimelineVendorSpanDto[];
  readonly script_units: readonly ScriptUnitRowDto[];
  readonly translation_checks: readonly TranslationCheckItemDto[];
  readonly transitions: readonly TransitionProvenanceItemDto[];
  readonly source_units: readonly SourceUnitPreviewDto[];
  readonly voice_sequence: readonly VoiceSequenceSlotDto[];
  readonly audio_segments: readonly AudioSegmentItemDto[];
  readonly explicit_disclosure: ExplicitDisclosureStatusDto;
}

export interface FixtureDetailDto {
  readonly summary: TestbenchFixtureSummary;
  readonly license_note: string;
  readonly prod_fail_commit: string | null;
  readonly candidate_pass_commit: string | null;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly expected: Readonly<Record<string, unknown>>;
}

export interface PromptCompareResultDto {
  readonly compare_id: string;
  readonly caller_source: string;
  readonly baseline: InspectRunReportDto;
  readonly candidate: InspectRunReportDto;
  readonly duration_delta_ms: number;
  readonly emitted_utterance_delta: number;
}

export interface CreateSingleRunInput {
  readonly mode: "inspect" | "e2e" | "account_scenario" | "deletion";
  readonly postId: string;
  readonly fixtureId: string | null;
  readonly stopAt: PipelineStage | null;
  readonly overrides: RunOverrideConfig;
  readonly units: readonly Readonly<Record<string, unknown>>[];
  readonly estimatedCostMicros: number;
  readonly budgetConfirmed: boolean;
}

async function parseJsonOrThrow<T>(response: Response): Promise<T> {
  const payload = (await response.json()) as T & { error_code?: string; message?: string };
  if (!response.ok) {
    const code = payload.error_code ?? `HTTP_${response.status}`;
    const msg = payload.message ?? "请求失败";
    throw new Error(`${code}: ${msg}`);
  }
  return payload;
}

function buildInspectPayload(input: CreateSingleRunInput): Record<string, unknown> {
  return {
    post_id: input.postId,
    region_code: input.overrides.regionCode,
    cache_domain: "PUBLIC",
    ...(input.stopAt ? { stop_at: input.stopAt } : {}),
    language_prefs: {
      target_lang: input.overrides.targetLang,
      passthrough_langs: input.overrides.exemptLangs,
      per_post_override: input.overrides.readMode,
    },
    director_prefs: {
      playback_style: input.overrides.playbackStyle,
      density_tier: input.overrides.densityTier,
      op_must_read: input.overrides.opMustRead,
      pitfall_boost: input.overrides.pitfallBoost,
      filter_low_info: input.overrides.filterLowInfo,
    },
    units: input.units,
  };
}

export async function createSingleRun(input: CreateSingleRunInput): Promise<{
  readonly runId: string;
  readonly inspectReport?: InspectRunReportDto;
}> {
  const unifiedRes = await fetch("/api/runs", {
    method: "POST",
    headers: buildTestbenchHeaders({ "content-type": "application/json" }),
    body: JSON.stringify({
      mode: input.mode,
      region_code: input.overrides.regionCode,
      evidence_mode: input.overrides.evidenceMode,
      fixture_id: input.fixtureId,
      stop_at: input.stopAt,
      overrides: input.overrides,
      post_id: input.postId,
      units: input.units,
      estimated_cost_micros: input.estimatedCostMicros,
      budget_confirmed: input.budgetConfirmed,
    }),
  });

  if (unifiedRes.status !== 404) {
    const data = await parseJsonOrThrow<{
      run_id?: string;
      run?: { run_id: string };
      inspect_report?: InspectRunReportDto;
    }>(unifiedRes);
    const runId = data.run_id ?? data.run?.run_id ?? data.inspect_report?.run_id ?? "run_latest";
    return {
      runId,
      ...(data.inspect_report ? { inspectReport: data.inspect_report } : {}),
    };
  }

  if (input.mode === "e2e") {
    const e2eRes = await fetch("/api/e2e/run", {
      method: "POST",
      headers: buildTestbenchHeaders({ "content-type": "application/json" }),
      body: JSON.stringify({ region_code: input.overrides.regionCode }),
    });
    const e2eData = await parseJsonOrThrow<{ run_id: string }>(e2eRes);
    return { runId: e2eData.run_id };
  }

  const inspectRes = await fetch("/api/inspect/run", {
    method: "POST",
    headers: buildTestbenchHeaders({ "content-type": "application/json" }),
    body: JSON.stringify(buildInspectPayload(input)),
  });
  const report = await parseJsonOrThrow<InspectRunReportDto>(inspectRes);
  return { runId: report.run_id, inspectReport: report };
}

export async function rerunSingleRun(runId: string): Promise<{ readonly run_id: string }> {
  const res = await fetch(`/api/runs/${encodeURIComponent(runId)}/rerun`, {
    method: "POST",
    headers: buildTestbenchHeaders({ "content-type": "application/json" }),
    body: JSON.stringify({}),
  });
  return parseJsonOrThrow<{ readonly run_id: string }>(res);
}

export async function listRuns(filters?: {
  readonly regionCode?: RegionCode;
  readonly mode?: string;
  readonly status?: string;
  readonly gitSha?: string;
  readonly configVersion?: string;
}): Promise<readonly TestbenchRunRecord[]> {
  const params = new URLSearchParams();
  if (filters?.regionCode) {
    params.set("region_code", filters.regionCode);
  }
  if (filters?.mode) {
    params.set("mode", filters.mode);
  }
  if (filters?.status) {
    params.set("status", filters.status);
  }
  if (filters?.gitSha) {
    params.set("git_sha", filters.gitSha);
  }
  if (filters?.configVersion) {
    params.set("config_version", filters.configVersion);
  }
  const qs = params.toString();
  const primaryUrl = qs ? `/api/runs?${qs}` : "/api/runs";
  const res = await fetch(primaryUrl, { headers: buildTestbenchHeaders() });
  if (res.status !== 404) {
    const body = await parseJsonOrThrow<{ items: readonly TestbenchRunRecord[] }>(res);
    return body.items;
  }
  const fallbackRes = await fetch("/api/v1/runs", { headers: buildTestbenchHeaders() });
  const fallbackBody = await parseJsonOrThrow<{ items: readonly TestbenchRunRecord[] }>(
    fallbackRes,
  );
  return fallbackBody.items;
}

export async function getRunDetail(runId: string): Promise<RunDetailDto | null> {
  const primaryRes = await fetch(`/api/runs/${encodeURIComponent(runId)}`, {
    headers: buildTestbenchHeaders(),
  });
  if (primaryRes.status === 200) {
    const body = (await primaryRes.json()) as { detail?: RunDetailDto } & Partial<RunDetailDto>;
    if (body.detail) {
      return body.detail;
    }
    if (body.run_id && body.steps) {
      return body as RunDetailDto;
    }
  }
  if (primaryRes.status !== 404) {
    return null;
  }
  const v1Res = await fetch(`/api/v1/runs/${encodeURIComponent(runId)}`, {
    headers: buildTestbenchHeaders(),
  });
  if (!v1Res.ok) {
    return null;
  }
  return null;
}

export async function postLocalPromptCompare(input: {
  readonly post_id: string;
  readonly region_code: RegionCode;
  readonly baseline_prompt_tag: string;
  readonly candidate_system_prompt: string;
  readonly language_prefs: Record<string, unknown>;
  readonly director_prefs: Record<string, unknown>;
  readonly units: readonly Record<string, unknown>[];
}): Promise<PromptCompareResultDto> {
  const res = await fetch("/local/prompt-compare", {
    method: "POST",
    headers: buildTestbenchHeaders({ "content-type": "application/json" }),
    body: JSON.stringify({
      post_id: input.post_id,
      region_code: input.region_code,
      cache_domain: "PUBLIC",
      stop_at: "director",
      baseline_prompt_override: {
        promptVersionTag: input.baseline_prompt_tag,
      },
      candidate_prompt_override: {
        selectorSystemPrompt: input.candidate_system_prompt,
        promptVersionTag: `${input.baseline_prompt_tag}-candidate`,
      },
      language_prefs: input.language_prefs,
      director_prefs: input.director_prefs,
      units: input.units,
    }),
  });
  return parseJsonOrThrow<PromptCompareResultDto>(res);
}

export async function compareRunsOrSuites(input: {
  readonly kind: "run" | "suite";
  readonly baselineId: string;
  readonly candidateId: string;
}): Promise<TestbenchCompareResult> {
  const qs = new URLSearchParams({
    a: input.baselineId,
    b: input.candidateId,
    kind: input.kind,
    format: "json",
  });
  const getRes = await fetch(`/api/compare?${qs.toString()}`, {
    headers: buildTestbenchHeaders(),
  });
  if (getRes.status !== 404) {
    return parseJsonOrThrow<TestbenchCompareResult>(getRes);
  }
  const postRes = await fetch("/api/v1/compare", {
    method: "POST",
    headers: buildTestbenchHeaders({ "content-type": "application/json" }),
    body: JSON.stringify({
      kind: input.kind,
      baseline_id: input.baselineId,
      candidate_id: input.candidateId,
      export_format: "json",
    }),
  });
  return parseJsonOrThrow<TestbenchCompareResult>(postRes);
}

export async function listActiveBaselines(
  regionCode: RegionCode,
): Promise<readonly BaselineRecord[]> {
  const res = await fetch(`/api/v1/baselines?region_code=${encodeURIComponent(regionCode)}`, {
    headers: buildTestbenchHeaders(),
  });
  const body = await parseJsonOrThrow<{ items: readonly BaselineRecord[] }>(res);
  return body.items;
}

export async function listFixtures(
  regionCode: RegionCode,
): Promise<readonly TestbenchFixtureSummary[]> {
  const res = await fetch(`/api/fixtures?region=${encodeURIComponent(regionCode)}`, {
    headers: buildTestbenchHeaders(),
  });
  if (res.status !== 404) {
    const body = await parseJsonOrThrow<{ items: readonly TestbenchFixtureSummary[] }>(res);
    return body.items;
  }
  const v1Res = await fetch("/api/v1/fixtures", {
    headers: buildTestbenchHeaders(),
  });
  const v1Body = await parseJsonOrThrow<{ items: readonly TestbenchFixtureSummary[] }>(v1Res);
  return v1Body.items;
}

export async function getFixtureDetail(
  fixtureId: string,
  regionCode: RegionCode,
): Promise<FixtureDetailDto | null> {
  const res = await fetch(
    `/api/fixtures/${encodeURIComponent(fixtureId)}?region=${encodeURIComponent(regionCode)}`,
    { headers: buildTestbenchHeaders() },
  );
  if (res.status === 200) {
    const body = (await res.json()) as { fixture?: FixtureDetailDto; detail?: FixtureDetailDto };
    if (body.detail) {
      return body.detail;
    }
    if (body.fixture && "summary" in body.fixture) {
      return body.fixture;
    }
  }
  return null;
}

export async function fetchAudioBlobUrl(signedUrl: string): Promise<{
  readonly blobUrl: string;
  readonly bytes: Uint8Array;
}> {
  const res = await fetch(signedUrl, { headers: buildTestbenchHeaders() });
  if (!res.ok) {
    throw new Error(`HTTP_${res.status}: 音频加载失败`);
  }
  const arrayBuffer = await res.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  const contentType = res.headers.get("content-type") ?? "audio/wav";
  const blob = new Blob([bytes], { type: contentType });
  const blobUrl = URL.createObjectURL(blob);
  return { blobUrl, bytes };
}
