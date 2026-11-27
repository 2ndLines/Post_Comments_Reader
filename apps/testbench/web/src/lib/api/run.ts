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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown, fallback: string): string {
  return typeof value === "string" && value.length > 0 ? value : fallback;
}

function asNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function asRegionCode(value: unknown): RegionCode {
  return value === "CN-Region" || value === "Global-Region" ? value : "Global-Region";
}

function asEvidenceLevel(value: unknown): EvidenceLevel {
  if (value === "MOCK" || value === "REPLAY" || value === "LIVE" || value === "DEVICE") {
    return value;
  }
  return "MOCK";
}

const VALID_PIPELINE_STAGES: ReadonlySet<string> = new Set<PipelineStage>([
  "canonicalize",
  "rerank",
  "moderation",
  "director",
  "tts_sanitize",
  "tts_synthesize",
  "audio_postproc",
]);

const STEP_TO_STAGE_MAP: Readonly<Record<string, PipelineStage>> = {
  canonicalize: "canonicalize",
  clean: "canonicalize",
  rerank: "rerank",
  moderation: "moderation",
  director: "director",
  script: "director",
  tts_sanitize: "tts_sanitize",
  tts_synthesize: "tts_synthesize",
  tts_synth: "tts_synthesize",
  audio_postproc: "audio_postproc",
};

function mapPipelineStage(value: unknown): PipelineStage | null {
  if (typeof value !== "string") {
    return null;
  }
  if (VALID_PIPELINE_STAGES.has(value)) {
    return value as PipelineStage;
  }
  return STEP_TO_STAGE_MAP[value] ?? null;
}

function mapInspectStatus(value: unknown): InspectRunReportDto["status"] {
  if (value === "COMPLETED" || value === "completed") {
    return "COMPLETED";
  }
  if (value === "STOPPED_AT_HOOK" || value === "stopped_at_step") {
    return "STOPPED_AT_HOOK";
  }
  if (value === "BLOCKED" || value === "blocked") {
    return "BLOCKED";
  }
  if (
    value === "ABORTED" ||
    value === "aborted" ||
    value === "failed" ||
    value === "budget_exceeded"
  ) {
    return "ABORTED";
  }
  return "COMPLETED";
}

function resolveRunKind(
  rawKind: unknown,
  callerSource: string,
  fixtureId: string | null,
): TestbenchRunMode {
  if (callerSource === "workbench_deletion" || fixtureId?.startsWith("deletion:")) {
    return "deletion";
  }
  if (
    rawKind === "inspect" ||
    rawKind === "e2e" ||
    rawKind === "suite" ||
    rawKind === "account_scenario" ||
    rawKind === "deletion"
  ) {
    return rawKind;
  }
  return "inspect";
}

function buildInspectBody(input: CreateSingleRunInput): Record<string, unknown> {
  const hasFixture = typeof input.fixtureId === "string" && input.fixtureId.trim().length > 0;
  const promptVersion = input.overrides.promptVersion.trim();
  const vendorCombo = input.overrides.vendorCombo.trim();
  const voiceTableVersion = input.overrides.voiceTableVersion.trim();
  return {
    mode: "inspect",
    ...(hasFixture
      ? { fixture_id: input.fixtureId }
      : { post_id: input.postId, units: input.units }),
    region_code: input.overrides.regionCode,
    vendor_mode: input.overrides.evidenceMode,
    tier_code: input.overrides.tierCode,
    cache_domain: "PUBLIC",
    ...(input.stopAt ? { stop_at: input.stopAt } : {}),
    ...(promptVersion.length > 0 ? { prompt_version: promptVersion } : {}),
    ...(vendorCombo.length > 0 ? { vendor_combo: vendorCombo } : {}),
    ...(voiceTableVersion.length > 0 ? { voice_table_version: voiceTableVersion } : {}),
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
    estimated_cost_micros: input.estimatedCostMicros,
    confirm_over_budget: input.budgetConfirmed,
  };
}

function buildAccountScenarioBody(input: CreateSingleRunInput): Record<string, unknown> {
  return {
    mode: "account_scenario",
    region_code: input.overrides.regionCode,
    initial_tier: input.overrides.tierCode,
    initial_balance_mc: 5_000,
    events: [
      {
        event_kind: "app_store_notification",
        notification_type: "DID_RENEW",
        target_tier: input.overrides.tierCode,
        grant_mc: 100_000,
      },
      {
        event_kind: "create_job",
        billed_chars: 120,
        audio_duration_ms: 6_000,
      },
      {
        event_kind: "replay_listen",
        expected_delta_mc: 0,
      },
    ],
  };
}

export function buildSingleRunRequestBody(input: CreateSingleRunInput): Record<string, unknown> {
  if (input.mode === "e2e") {
    return {
      mode: "e2e",
      region_code: input.overrides.regionCode,
    };
  }
  if (input.mode === "account_scenario") {
    return buildAccountScenarioBody(input);
  }
  if (input.mode === "deletion") {
    return {
      mode: "deletion",
      region_code: input.overrides.regionCode,
    };
  }
  return buildInspectBody(input);
}

function extractInspectReportFromResponse(
  data: Record<string, unknown>,
): InspectRunReportDto | null {
  if (isRecord(data.inspect_report)) {
    return data.inspect_report as unknown as InspectRunReportDto;
  }
  if (data.caller_source === "workbench_inspect" && Array.isArray(data.stages)) {
    return data as unknown as InspectRunReportDto;
  }
  return null;
}

function buildInspectFallbackPayload(input: CreateSingleRunInput): Record<string, unknown> {
  const { mode: _ignored, ...rest } = buildInspectBody(input);
  return rest;
}

export async function createSingleRun(input: CreateSingleRunInput): Promise<{
  readonly runId: string;
  readonly inspectReport?: InspectRunReportDto;
}> {
  const unifiedRes = await fetch("/api/runs", {
    method: "POST",
    headers: buildTestbenchHeaders({ "content-type": "application/json" }),
    body: JSON.stringify(buildSingleRunRequestBody(input)),
  });

  if (unifiedRes.status !== 404) {
    const data = await parseJsonOrThrow<Record<string, unknown>>(unifiedRes);
    const runObj = isRecord(data.run) ? data.run : null;
    const inspectReport = extractInspectReportFromResponse(data);
    const runId = asString(data.run_id ?? runObj?.run_id ?? inspectReport?.run_id, "run_latest");
    return {
      runId,
      ...(inspectReport ? { inspectReport } : {}),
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
    body: JSON.stringify(buildInspectFallbackPayload(input)),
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

const VALID_UTTERANCE_KINDS: ReadonlySet<string> = new Set([
  "HOST_TRANSITION",
  "SAME_LANG_VERBATIM",
  "CROSS_LANG_TRANSLATED",
  "MEDIA_NOTICE",
]);

const SPEAKER_ROLE_LABELS: Readonly<Record<string, string>> = {
  HOST: "主持人",
  OP: "发帖作者",
  COMMENTER: "讨论参与者",
};

function mapUtteranceKind(raw: unknown): ScriptUnitRowDto["utterance_kind"] {
  if (typeof raw === "string" && VALID_UTTERANCE_KINDS.has(raw)) {
    return raw as ScriptUnitRowDto["utterance_kind"];
  }
  return "SAME_LANG_VERBATIM";
}

function mapSpeakerRoleLabel(raw: unknown): string {
  if (typeof raw === "string" && raw in SPEAKER_ROLE_LABELS) {
    return SPEAKER_ROLE_LABELS[raw] ?? raw;
  }
  return asString(raw, "发言人");
}

function mapScriptUnitsFromRunner(rawScript: unknown): readonly ScriptUnitRowDto[] {
  if (!Array.isArray(rawScript)) {
    return [];
  }
  return rawScript.filter(isRecord).map((row, idx) => {
    const sha = asString(row.text_sha256, "0".repeat(64));
    const clientSha = typeof row.client_text_sha256 === "string" ? row.client_text_sha256 : null;
    const serverSha = asString(row.server_text_sha256, sha);
    return {
      seq: asNumber(row.utterance_seq ?? row.seq, idx + 1),
      unit_id: asString(row.unit_id, `u_${idx + 1}`),
      author_id: asString(row.author_id, "unknown"),
      speaker_role: mapSpeakerRoleLabel(row.speaker_role),
      voice_slot: asString(row.voice_slot, "HOST_PRIMARY"),
      utterance_kind: mapUtteranceKind(row.utterance_kind),
      emotion: asString(row.emotion, "NEUTRAL"),
      pause_before_ms: asNumber(row.pause_before_ms, 0),
      display_text: asString(row.tts_text_summary ?? row.display_text, ""),
      text_sha256: sha,
      client_text_sha256: clientSha ?? serverSha,
      hash_matched: row.hash_match === true || row.hash_matched === true,
    };
  });
}

function mapTranslationVerdict(
  disposition: unknown,
  passed: boolean,
): TranslationCheckItemDto["verdict"] {
  if (disposition === "retranslated") {
    return "retried";
  }
  if (disposition === "dropped") {
    return "dropped";
  }
  return passed ? "passed" : "rejected";
}

function buildTranslationActionNote(verdict: TranslationCheckItemDto["verdict"]): string {
  if (verdict === "passed") {
    return "实体、数值、极性与联系方式校验全部通过。";
  }
  if (verdict === "retried") {
    return "首轮译文存在风险，已触发安全重译。";
  }
  if (verdict === "dropped") {
    return "译文一致性校验未通过，已安全丢弃该片段。";
  }
  return "译文一致性校验未通过，已拦截。";
}

function mapTranslationChecksFromRunner(rawChecks: unknown): readonly TranslationCheckItemDto[] {
  if (!Array.isArray(rawChecks)) {
    return [];
  }
  return rawChecks.filter(isRecord).map((row, idx) => {
    const passed = row.passed === true;
    const verdict = mapTranslationVerdict(row.disposition, passed);
    return {
      unit_id: asString(row.unit_id, `tr_unit_${idx + 1}`),
      original_text: asString(row.source_text, ""),
      translated_text: asString(row.translated_text, ""),
      entities_preserved: row.entity_ok !== false,
      numbers_preserved: row.number_ok !== false,
      polarity_preserved: row.polarity_ok !== false,
      contact_leak_detected: row.no_new_contact_ok === false,
      verdict,
      action_note: buildTranslationActionNote(verdict),
    };
  });
}

function mapTransitionsFromRunner(rawTransitions: unknown): readonly TransitionProvenanceItemDto[] {
  if (!Array.isArray(rawTransitions)) {
    return [];
  }
  return rawTransitions.filter(isRecord).map((row, idx) => {
    const refIds = Array.isArray(row.referenced_unit_ids)
      ? row.referenced_unit_ids.map((v) => String(v))
      : [];
    const refEntities = Array.isArray(row.referenced_entities)
      ? row.referenced_entities.map((v) => String(v))
      : [];
    const seq = asNumber(row.utterance_seq, idx + 1);
    const chapterId = asString(row.chapter_id, "ch_0");
    return {
      transition_id: `tr_${seq}_${chapterId}`,
      template_id: asString(row.template_id, "tpl_topic"),
      rendered_text: asString(row.host_text, ""),
      anchors: refIds.map((targetUnitId, anchorIdx) => ({
        slot_name: `引用单元 ${anchorIdx + 1}`,
        entity_text: refEntities[anchorIdx] ?? targetUnitId,
        target_unit_id: targetUnitId,
      })),
    };
  });
}

function extractUnitsFromRequestArtifacts(rawArtifacts: unknown): readonly SourceUnitPreviewDto[] {
  if (!Array.isArray(rawArtifacts)) {
    return [];
  }
  const reqArt = rawArtifacts.find(
    (item) => isRecord(item) && item.artifact_key === "run_request.json",
  );
  if (!isRecord(reqArt) || !isRecord(reqArt.meta)) {
    return [];
  }
  const rawJson = reqArt.meta.request_json;
  if (typeof rawJson !== "string") {
    return [];
  }
  try {
    const parsed = JSON.parse(rawJson) as unknown;
    if (!isRecord(parsed) || !isRecord(parsed.payload)) {
      return [];
    }
    const payload = parsed.payload;
    const rawUnits = Array.isArray(payload.units)
      ? payload.units
      : isRecord(payload.canonical_post) && Array.isArray(payload.canonical_post.units)
        ? payload.canonical_post.units
        : [];
    return rawUnits.filter(isRecord).map((u, idx) => ({
      unit_id: asString(u.unit_id ?? u.unitId, `u_${idx + 1}`),
      author_id: asString(u.author_id ?? u.authorId, "unknown"),
      clean_text: asString(u.clean_text ?? u.cleanText, ""),
      text_sha256: asString(u.text_sha256, "0".repeat(64)),
    }));
  } catch {
    return [];
  }
}

function mapSourceUnitsFromRunner(
  rawArtifacts: unknown,
  scriptUnits: readonly ScriptUnitRowDto[],
  checks: readonly TranslationCheckItemDto[],
): readonly SourceUnitPreviewDto[] {
  const fromRequest = extractUnitsFromRequestArtifacts(rawArtifacts);
  if (fromRequest.length > 0) {
    return fromRequest;
  }
  const checkTextByUnit = new Map(checks.map((c) => [c.unit_id, c.original_text]));
  const seen = new Set<string>();
  const out: SourceUnitPreviewDto[] = [];
  for (const row of scriptUnits) {
    if (row.utterance_kind === "HOST_TRANSITION" || seen.has(row.unit_id)) {
      continue;
    }
    seen.add(row.unit_id);
    out.push({
      unit_id: row.unit_id,
      author_id: row.author_id,
      clean_text: checkTextByUnit.get(row.unit_id) ?? row.display_text,
      text_sha256: row.text_sha256,
    });
  }
  return out;
}

function mapVoiceSequenceFromRunner(
  detail: Record<string, unknown> | null,
  scriptUnits: readonly ScriptUnitRowDto[],
): readonly VoiceSequenceSlotDto[] {
  const adjacency = detail && isRecord(detail.voice_adjacency) ? detail.voice_adjacency : null;
  const strip = adjacency && Array.isArray(adjacency.strip) ? adjacency.strip : [];
  if (strip.length === 0) {
    return scriptUnits.map((u) => ({
      seq: u.seq,
      author_id: u.author_id,
      speaker_label: u.speaker_role,
      voice_slot: u.voice_slot,
    }));
  }
  const roleBySeq = new Map(scriptUnits.map((u) => [u.seq, u.speaker_role]));
  return strip.filter(isRecord).map((row, idx) => {
    const seq = asNumber(row.utterance_seq, idx + 1);
    return {
      seq,
      author_id: asString(row.author_id, "unknown"),
      speaker_label: roleBySeq.get(seq) ?? "发言人",
      voice_slot: asString(row.voice_slot, "HOST_PRIMARY"),
    };
  });
}

function mapAudioSegmentsFromRunner(
  runId: string,
  audio: Record<string, unknown> | null,
  scriptUnits: readonly ScriptUnitRowDto[],
): readonly AudioSegmentItemDto[] {
  const rawSegments = audio && Array.isArray(audio.segments) ? audio.segments : [];
  const scriptBySeq = new Map(scriptUnits.map((u) => [u.seq, u]));
  return rawSegments.filter(isRecord).map((seg, idx) => {
    const seq = asNumber(seg.utterance_seq, idx + 1);
    const segKey = asString(seg.segment_key, `seg_${String(seq).padStart(3, "0")}.wav`);
    const scriptMatch = scriptBySeq.get(seq);
    const ttsText = scriptMatch?.display_text ?? "";
    return {
      segment_id: segKey,
      seq,
      speaker_label: scriptMatch?.speaker_role ?? "播报片段",
      voice_slot: scriptMatch?.voice_slot ?? "HOST_PRIMARY",
      signed_url: `/api/runs/${encodeURIComponent(runId)}/artifacts/${encodeURIComponent(segKey)}`,
      duration_ms: asNumber(seg.duration_ms, 0),
      pause_before_ms: scriptMatch?.pause_before_ms ?? 0,
      lufs: asNumber(seg.integrated_lufs, -16),
      true_peak_dbtp: asNumber(seg.true_peak_dbtp, -1),
      implicit_disclosure_detected: seg.implicit_marker_detected === true,
      watermark_detected: seg.implicit_marker_detected === true,
      tts_text: ttsText,
      asr_text: seg.cer === 0 ? ttsText : "",
      cer: asNumber(seg.cer, 0),
      diff_hunks: [],
    };
  });
}

function mapExplicitDisclosureFromRunner(
  audio: Record<string, unknown> | null,
): ExplicitDisclosureStatusDto {
  const rawSegments = audio && Array.isArray(audio.segments) ? audio.segments : [];
  const first = rawSegments.length > 0 && isRecord(rawSegments[0]) ? rawSegments[0] : null;
  const g10Passed = audio?.g10_passed === true;
  return {
    present: first ? first.explicit_disclosure_present === true || g10Passed : false,
    position_rule: "节目开场首句",
    offset_ms: 0,
    compliant: first ? first.explicit_disclosure_compliant === true || g10Passed : false,
  };
}

function mapTimelineEventKind(rawKind: unknown): TimelineVendorSpanDto["event_kind"] {
  if (rawKind === "failover" || rawKind === "retry" || rawKind === "circuit_open") {
    return rawKind;
  }
  return "normal";
}

function mapVendorSpansFromTimeline(
  timeline: Record<string, unknown> | null,
): readonly TimelineVendorSpanDto[] {
  if (!timeline) {
    return [];
  }
  const rawSpans = Array.isArray(timeline.spans) ? timeline.spans.filter(isRecord) : [];
  const rawEvents = Array.isArray(timeline.events) ? timeline.events.filter(isRecord) : [];
  const eventByMs = new Map<number, Record<string, unknown>>();
  for (const ev of rawEvents) {
    if (typeof ev.at_ms === "number") {
      eventByMs.set(ev.at_ms, ev);
    }
  }
  const matchedEventTimes = new Set<number>();
  const vendorSpans: TimelineVendorSpanDto[] = rawSpans
    .filter((s) => s.kind === "vendor_call")
    .map((span, idx) => {
      const offsetMs = asNumber(span.start_ms, 0);
      const matched = eventByMs.get(offsetMs);
      if (matched) {
        matchedEventTimes.add(offsetMs);
      }
      const label = asString(span.label, "tts_synth");
      return {
        span_id: asString(span.id, `span_${idx}`),
        vendor_id: asString(span.provider_id, "mock"),
        model_id: asString(span.model_id, "default"),
        task_kind: label.startsWith("tts:") ? "tts_synth" : label,
        offset_ms: offsetMs,
        duration_ms: asNumber(span.duration_ms, 0),
        cost_micros: 0,
        event_kind: matched ? mapTimelineEventKind(matched.kind) : "normal",
        detail: matched ? asString(matched.detail, label) : label,
      };
    });
  for (let i = 0; i < rawEvents.length; i += 1) {
    const ev = rawEvents[i];
    if (!ev) {
      continue;
    }
    const atMs = asNumber(ev.at_ms, 0);
    if (matchedEventTimes.has(atMs)) {
      continue;
    }
    vendorSpans.push({
      span_id: `ev_${i}_${atMs}`,
      vendor_id: "failover",
      model_id: "router",
      task_kind: "tts_synth",
      offset_ms: atMs,
      duration_ms: 0,
      cost_micros: 0,
      event_kind: mapTimelineEventKind(ev.kind),
      detail: asString(ev.detail, "failover"),
    });
  }
  return vendorSpans;
}

function mapStoredRunSteps(rawSteps: unknown): readonly RunStepDetailDto[] {
  if (!Array.isArray(rawSteps)) {
    return [];
  }
  return rawSteps.filter(isRecord).map((step, idx) => ({
    step_id: asString(step.step_id, `step_${idx}`),
    step_name: asString(step.step_name, "clean"),
    seq: asNumber(step.seq, idx),
    status: asString(step.status, "completed"),
    duration_ms: asNumber(step.duration_ms, 0),
    provider_id: typeof step.provider_id === "string" ? step.provider_id : null,
    model_id: typeof step.model_id === "string" ? step.model_id : null,
    cost_micros: asNumber(step.cost_micros, 0),
    input_summary: isRecord(step.input_summary) ? step.input_summary : {},
    output_summary: isRecord(step.output_summary) ? step.output_summary : {},
    error_code: typeof step.error_code === "string" ? step.error_code : null,
    error_message: typeof step.error_message === "string" ? step.error_message : null,
  }));
}

function mapModeDetailFallbackSteps(
  detail: Record<string, unknown> | null,
  runId: string,
): readonly RunStepDetailDto[] {
  if (!detail) {
    return [];
  }
  if (Array.isArray(detail.steps)) {
    return detail.steps.filter(isRecord).map((step, idx) => ({
      step_id: `${runId}_e2e_${idx}`,
      step_name: asString(step.step, `e2e_step_${idx}`),
      seq: idx,
      status: step.passed === true ? "completed" : "failed",
      duration_ms: asNumber(step.duration_ms, 0),
      provider_id: null,
      model_id: null,
      cost_micros: 0,
      input_summary: { status_code: asNumber(step.status_code, 0) },
      output_summary: { detail: asString(step.detail, "") },
      error_code: step.passed === true ? null : "E2E_STEP_FAILED",
      error_message: step.passed === true ? null : asString(step.detail, "E2E step failed"),
    }));
  }
  if (Array.isArray(detail.step_details)) {
    return detail.step_details.filter(isRecord).map((entry, idx) => {
      const snap = isRecord(entry.snapshot) ? entry.snapshot : {};
      const matched = snap.matched_expected !== false;
      return {
        step_id: `${runId}_acc_${idx}`,
        step_name: asString(snap.event_kind, `event_${idx}`),
        seq: asNumber(snap.step_seq, idx),
        status: matched ? "completed" : "failed",
        duration_ms: 0,
        provider_id: null,
        model_id: null,
        cost_micros: 0,
        input_summary: snap,
        output_summary: { detail: asString(entry.detail, "") },
        error_code: null,
        error_message: null,
      };
    });
  }
  if (detail.caller_source === "workbench_deletion") {
    return [
      {
        step_id: `${runId}_del_0`,
        step_name: "deletion",
        seq: 0,
        status: detail.passed === true ? "completed" : "failed",
        duration_ms: asNumber(detail.elapsed_ms, 0),
        provider_id: null,
        model_id: null,
        cost_micros: 0,
        input_summary: { test_account_id: asString(detail.test_account_id, "") },
        output_summary: {
          erasure_status: asString(detail.erasure_status, "COMPLETED"),
          residual_total: asNumber(detail.residual_total, 0),
          token_usable_after: asNumber(detail.token_usable_after, 0),
        },
        error_code: null,
        error_message: null,
      },
    ];
  }
  return [];
}

function mapTraceStageStatus(
  status: InspectRunReportDto["status"],
): "COMPLETED" | "BLOCKED" | "FAILED" {
  if (status === "BLOCKED") {
    return "BLOCKED";
  }
  if (status === "ABORTED") {
    return "FAILED";
  }
  return "COMPLETED";
}

function mapRawStageTrace(raw: unknown): InspectRunReportDto["stages"][number] | null {
  if (!isRecord(raw)) {
    return null;
  }
  const stage = mapPipelineStage(raw.stage);
  if (!stage) {
    return null;
  }
  return {
    stage,
    status: mapTraceStageStatus(mapInspectStatus(raw.status)),
    duration_ms: asNumber(raw.duration_ms, 0),
    input_summary: isRecord(raw.input_summary) ? raw.input_summary : {},
    output_summary: isRecord(raw.output_summary) ? raw.output_summary : {},
    metrics: isRecord(raw.metrics) ? (raw.metrics as Readonly<Record<string, number>>) : {},
    blocked_reason: typeof raw.blocked_reason === "string" ? raw.blocked_reason : null,
  };
}

function mapStepToStageTrace(step: RunStepDetailDto): InspectRunReportDto["stages"][number] | null {
  const stage = mapPipelineStage(step.step_name);
  if (!stage) {
    return null;
  }
  const status =
    step.status === "blocked" ? "BLOCKED" : step.status === "failed" ? "FAILED" : "COMPLETED";
  return {
    stage,
    status,
    duration_ms: step.duration_ms,
    input_summary: step.input_summary,
    output_summary: step.output_summary,
    metrics: {},
    blocked_reason: step.error_message,
  };
}

function buildInspectStagesFromSource(
  detailStages: unknown,
  steps: readonly RunStepDetailDto[],
): InspectRunReportDto["stages"] {
  if (Array.isArray(detailStages)) {
    const mapped = detailStages
      .map(mapRawStageTrace)
      .filter((item): item is InspectRunReportDto["stages"][number] => item !== null);
    if (mapped.length > 0) {
      return mapped;
    }
  }
  return steps
    .map(mapStepToStageTrace)
    .filter((item): item is InspectRunReportDto["stages"][number] => item !== null);
}

function isLegacyRunDetailDto(raw: unknown): raw is RunDetailDto {
  return (
    isRecord(raw) &&
    typeof raw.run_id === "string" &&
    Array.isArray(raw.steps) &&
    Array.isArray(raw.script_units) &&
    isRecord(raw.inspect_report)
  );
}

function pickNestedRecord(
  primary: unknown,
  detail: Record<string, unknown> | null,
  detailKey: string,
): Record<string, unknown> | null {
  if (isRecord(primary)) {
    return primary;
  }
  if (detail && isRecord(detail[detailKey])) {
    return detail[detailKey];
  }
  return null;
}

function resolveCostMicros(
  cost: Record<string, unknown> | null,
  run: Record<string, unknown>,
): number {
  const runCost = asNumber(run.cost_micros, 0);
  return cost ? asNumber(cost.actual_cost_micros, runCost) : runCost;
}

function resolveBudgetCapMicros(cost: Record<string, unknown> | null): number {
  return cost ? asNumber(cost.b_run_micros, 1_000_000) : 1_000_000;
}

function buildNormalizedRunDetail(
  rawBody: Record<string, unknown>,
  run: Record<string, unknown>,
): RunDetailDto {
  const detail = isRecord(rawBody.detail) ? rawBody.detail : null;
  const timeline = pickNestedRecord(rawBody.timeline, detail, "timeline");
  const audio = pickNestedRecord(rawBody.audio, detail, "audio");
  const cost = pickNestedRecord(rawBody.cost, detail, "cost_summary");

  const runId = asString(run.run_id, "run_unknown");
  const callerSource = detail
    ? asString(detail.caller_source, "workbench_inspect")
    : "workbench_inspect";
  const fixtureId = typeof run.fixture_id === "string" ? run.fixture_id : null;
  const regionCode = asRegionCode(run.region_code);
  const stopAtStep = mapPipelineStage(detail ? detail.stopped_at : run.stop_at_step);
  const detailDur = detail ? asNumber(detail.total_duration_ms, 0) : 0;
  const totalDurationMs = asNumber(run.duration_ms, detailDur);

  const storedSteps = mapStoredRunSteps(rawBody.steps);
  const steps = storedSteps.length > 0 ? storedSteps : mapModeDetailFallbackSteps(detail, runId);
  const scriptSource = Array.isArray(rawBody.script) ? rawBody.script : detail?.script_table;
  const scriptUnits = mapScriptUnitsFromRunner(scriptSource);
  const translationChecks = mapTranslationChecksFromRunner(detail?.translation_checks);
  const blockedReason =
    detail && typeof detail.blocked_reason === "string" ? detail.blocked_reason : null;

  return {
    run_id: runId,
    run_kind: resolveRunKind(run.run_kind, callerSource, fixtureId),
    region_code: regionCode,
    evidence_mode: asEvidenceLevel(run.evidence_mode),
    status: asString(run.status, "completed"),
    git_sha: asString(run.git_sha, "0000000"),
    config_version: asString(run.config_version, "local-dev"),
    fixture_id: fixtureId,
    stop_at_step: stopAtStep,
    total_duration_ms: totalDurationMs,
    ttfa_ms: timeline ? asNumber(timeline.ttfa_ms, 0) : 0,
    cost_micros: resolveCostMicros(cost, run),
    budget_cap_micros: resolveBudgetCapMicros(cost),
    inspect_report: {
      run_id: runId,
      caller_source: callerSource,
      ephemeral_task_id: asString(run.ephemeral_task_id, "tsk_unknown"),
      region_code: regionCode,
      status: mapInspectStatus(detail?.status ?? run.status),
      stopped_at: stopAtStep,
      blocked_reason: blockedReason,
      total_duration_ms: totalDurationMs,
      stages: buildInspectStagesFromSource(detail?.stages, steps),
    },
    steps,
    vendor_spans: mapVendorSpansFromTimeline(timeline),
    script_units: scriptUnits,
    translation_checks: translationChecks,
    transitions: mapTransitionsFromRunner(detail?.transition_provenance),
    source_units: mapSourceUnitsFromRunner(rawBody.artifacts, scriptUnits, translationChecks),
    voice_sequence: mapVoiceSequenceFromRunner(detail, scriptUnits),
    audio_segments: mapAudioSegmentsFromRunner(runId, audio, scriptUnits),
    explicit_disclosure: mapExplicitDisclosureFromRunner(audio),
  };
}

export function normalizeRunDetailResponse(rawBody: unknown): RunDetailDto | null {
  if (!isRecord(rawBody)) {
    return null;
  }
  if (isLegacyRunDetailDto(rawBody.detail)) {
    return rawBody.detail;
  }
  if (isLegacyRunDetailDto(rawBody)) {
    return rawBody;
  }
  if (!isRecord(rawBody.run)) {
    return null;
  }
  return buildNormalizedRunDetail(rawBody, rawBody.run);
}

export async function getRunDetail(runId: string): Promise<RunDetailDto | null> {
  const primaryRes = await fetch(`/api/runs/${encodeURIComponent(runId)}`, {
    headers: buildTestbenchHeaders(),
  });
  if (primaryRes.status === 200) {
    return normalizeRunDetailResponse((await primaryRes.json()) as unknown);
  }
  if (primaryRes.status !== 404) {
    return null;
  }
  const v1Res = await fetch(`/api/v1/runs/${encodeURIComponent(runId)}`, {
    headers: buildTestbenchHeaders(),
  });
  if (v1Res.status === 200) {
    return normalizeRunDetailResponse((await v1Res.json()) as unknown);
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
  const initialRes = await fetch(signedUrl, { headers: buildTestbenchHeaders() });
  if (!initialRes.ok) {
    throw new Error(`HTTP_${initialRes.status}: 音频加载失败`);
  }
  let audioRes = initialRes;
  const initialType = initialRes.headers.get("content-type") ?? "";
  if (initialType.includes("application/json")) {
    const meta = (await initialRes.json()) as { signed_url?: string };
    if (typeof meta.signed_url !== "string" || meta.signed_url.length === 0) {
      throw new Error("HTTP_404: 音频签名地址缺失");
    }
    audioRes = await fetch(meta.signed_url, { headers: buildTestbenchHeaders() });
    if (!audioRes.ok) {
      throw new Error(`HTTP_${audioRes.status}: 音频加载失败`);
    }
  }
  const arrayBuffer = await audioRes.arrayBuffer();
  const bytes = new Uint8Array(arrayBuffer);
  const contentType = audioRes.headers.get("content-type") ?? "audio/wav";
  const blob = new Blob([bytes], { type: contentType });
  const blobUrl = URL.createObjectURL(blob);
  return { blobUrl, bytes };
}
