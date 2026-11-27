import type {
  EvidenceLevel,
  GateSuiteName,
  GatesReportDto,
  RegionCode,
  TestbenchRole,
} from "@/lib/testbench-types.ts";
import { type ResourceTableProps, scrubSecretStrings } from "@pcr/ui";

export type OpsTableColumns<TData> = ResourceTableProps<TData>["columns"];

export type { RegionCode, TestbenchRole };
export type CurrencyCode = "CNY" | "USD";
export type TargetLanguageCode =
  | "zh-CN"
  | "zh-TW"
  | "en-US"
  | "en-GB"
  | "ja-JP"
  | "ko-KR"
  | "es-ES"
  | "fr-FR"
  | "de-DE"
  | "pt-BR"
  | "it-IT"
  | "ru-RU"
  | "id-ID"
  | "th-TH"
  | "vi-VN"
  | "ar-SA";

export type TestbenchSuiteName = "smoke" | "pr" | "release" | "nightly";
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
export const WAIVABLE_GATE_IDS = ["G6", "G8", "G11", "G15"] as const;
export type WaivableGateId = (typeof WAIVABLE_GATE_IDS)[number];
export type GateConclusion = "pass" | "fail" | "incomplete" | "waived" | "skipped";
export type SuiteRunStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "incomplete"
  | "aborted"
  | "budget_exceeded";

export interface TestbenchSuiteRunRecord {
  readonly suite_run_id: string;
  readonly suite_name: TestbenchSuiteName;
  readonly region_code: RegionCode;
  readonly env_mode: "local" | "staging";
  readonly evidence_mode: EvidenceLevel;
  readonly git_sha: string;
  readonly config_version: string;
  readonly status: SuiteRunStatus;
  readonly passed_count: number;
  readonly failed_count: number;
  readonly incomplete_count: number;
  readonly cost_micros: number;
  readonly duration_ms: number;
  readonly report_sha256: string;
  readonly started_at_epoch_ms: number;
  readonly finished_at_epoch_ms: number | null;
  readonly retention_expires_at_epoch_ms: number;
}

export interface TestbenchGateResultRecord {
  readonly gate_result_id: string;
  readonly suite_run_id: string;
  readonly gate_id: TestbenchGateId;
  readonly region_code: RegionCode;
  readonly metric_name: string;
  readonly metric_value: number;
  readonly threshold_value: number;
  readonly conclusion: GateConclusion;
  readonly passed: boolean;
  readonly evidence_mode: EvidenceLevel;
  readonly detail: string;
  readonly failed_fixture_ids: readonly string[];
  readonly evaluated_at_epoch_ms: number;
  readonly retention_expires_at_epoch_ms: number;
}

export interface AttestationWaiverItem {
  readonly waiver_id: string;
  readonly gate_id: WaivableGateId;
  readonly expires_at_epoch_ms: number;
}

export interface SignedGateAttestationV1Record {
  readonly attestation_id: string;
  readonly jws_compact: string;
  readonly payload: {
    readonly v: 1;
    readonly subject: {
      readonly kind: "config" | "server" | "ios_build";
      readonly version: string;
      readonly commit: string;
      readonly build_number?: string;
    };
    readonly region_code: RegionCode;
    readonly suite_name: TestbenchSuiteName;
    readonly evidence_mode: EvidenceLevel;
    readonly result: "pass" | "fail" | "incomplete";
    readonly gates: Readonly<Record<TestbenchGateId, GateConclusion>>;
    readonly waivers: readonly AttestationWaiverItem[];
    readonly report_sha256: string;
    readonly must_fail_caught_count: number;
    readonly must_fail_total_count: number;
    readonly issued_at_epoch_ms: number;
    readonly expires_at_epoch_ms: number;
  };
  readonly retention_expires_at_epoch_ms: number;
}

export type ClientResultSource = "xcode_cloud" | "local_xcuitest";

export interface ClientGateTagResult {
  readonly gate_id: TestbenchGateId;
  readonly test_case_name: string;
  readonly passed: boolean;
  readonly metric_value: number;
  readonly threshold_value: number;
  readonly duration_ms: number;
  readonly detail: string;
}

export interface ClientResultsImportRequest {
  readonly source: ClientResultSource;
  readonly region_code: RegionCode;
  readonly app_build_number: string;
  readonly client_bundle_version: string;
  readonly git_sha: string;
  readonly executed_at_epoch_ms: number;
  readonly junit_xml?: string;
  readonly gate_results: ClientGateTagResult[];
}

export interface ClientResultsRecord {
  readonly import_id: string;
  readonly source: ClientResultSource;
  readonly region_code: RegionCode;
  readonly app_build_number: string;
  readonly client_bundle_version: string;
  readonly git_sha: string;
  readonly executed_at_epoch_ms: number;
  readonly freshness_ttl_hours: number;
  readonly expires_at_epoch_ms: number;
  readonly imported_at_epoch_ms: number;
  readonly gate_results: readonly ClientGateTagResult[];
}

export type FailureCategory = "product_defect" | "fixture_issue" | "vendor_outage" | "gate_invalid";
export type FailureStatus = "open" | "claimed" | "triaged" | "retesting" | "closed";

export interface FailureRecord {
  readonly failure_id: string;
  readonly gate_id: TestbenchGateId;
  readonly suite_run_id: string;
  readonly suite_name: TestbenchSuiteName;
  readonly region_code: RegionCode;
  readonly status: FailureStatus;
  readonly assignee_actor_id: string | null;
  readonly category: FailureCategory | null;
  readonly fix_commit_sha: string | null;
  readonly retest_run_id: string | null;
  readonly consecutive_vendor_failures: number;
  readonly suggest_runtime_flag_check: boolean;
  readonly created_at_epoch_ms: number;
  readonly triage_due_epoch_ms: number;
  readonly triaged_at_epoch_ms: number | null;
  readonly closed_at_epoch_ms: number | null;
}

export type WaiverStatus =
  | "pending"
  | "approved"
  | "rejected"
  | "expired"
  | "retest_passed"
  | "retest_failed";

export interface WaiverRecord {
  readonly waiver_id: string;
  readonly gate_id: WaivableGateId;
  readonly subject_version: string;
  readonly region_code: RegionCode;
  readonly status: WaiverStatus;
  readonly reason: string;
  readonly impact_assessment: string;
  readonly remediation_plan: string;
  readonly requested_by: string;
  readonly approved_by: string | null;
  readonly retest_run_id: string | null;
  readonly retest_passed: boolean | null;
  readonly created_at_epoch_ms: number;
  readonly expires_at_epoch_ms: number;
}

export interface WaiverCreateRequest {
  readonly gate_id: WaivableGateId;
  readonly subject_version: string;
  readonly region_code: RegionCode;
  readonly reason: string;
  readonly impact_assessment: string;
  readonly remediation_plan: string;
  readonly ttl_hours: number;
  readonly requested_by: string;
}

export interface WaiverDecisionRequest {
  readonly decision: "approve" | "reject";
  readonly approver_id: string;
  readonly comment: string;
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

export interface RegressionAlert {
  readonly alert_id: string;
  readonly region_code: RegionCode;
  readonly baseline_id: string;
  readonly suite_run_id: string;
  readonly metric_name: string;
  readonly baseline_value: number;
  readonly current_value: number;
  readonly delta_ratio: number;
  readonly threshold_ratio: number;
  readonly triggered_at_epoch_ms: number;
}

export interface RecordingRecord {
  readonly recording_id: string;
  readonly vendor_id: string;
  readonly model_or_voice_version: string;
  readonly adapter_version: string;
  readonly fixture_id: string;
  readonly region_code: RegionCode;
  readonly freshness_status: "fresh" | "expired" | "adapter_changed";
  readonly max_age_hours: number;
  readonly recorded_at_epoch_ms: number;
  readonly expires_at_epoch_ms: number;
  readonly diff_summary: string | null;
}

export type ReviewTaskKind = "naturalness_g6" | "translation_spot_g1" | "key_info_qual";
export type ReviewTaskStatus =
  | "open"
  | "in_progress"
  | "tiebreaker_required"
  | "completed"
  | "expired";

export interface ReviewTaskCreateRequest {
  readonly kind: ReviewTaskKind;
  readonly region_code: RegionCode;
  readonly fixture_ids: string[];
  readonly required_reviewers_count: number;
  readonly deadline_epoch_ms: number;
  readonly created_by: string;
}

export interface ReviewTaskRecord {
  readonly task_id: string;
  readonly kind: ReviewTaskKind;
  readonly region_code: RegionCode;
  readonly fixture_ids: readonly string[];
  readonly required_reviewers_count: number;
  readonly assigned_reviewers: readonly string[];
  readonly blind_pair_seed: string;
  readonly status: ReviewTaskStatus;
  readonly created_by: string;
  readonly created_at_epoch_ms: number;
  readonly deadline_epoch_ms: number;
}

export interface ReviewScoreSubmitRequest {
  readonly fixture_id: string;
  readonly reviewer_id: string;
  readonly blind_slot: "A" | "B" | "SINGLE";
  readonly score: number;
  readonly rubric_version: string;
  readonly note?: string;
}

export interface ReviewScoreRecord {
  readonly score_id: string;
  readonly task_id: string;
  readonly fixture_id: string;
  readonly reviewer_id: string;
  readonly blind_slot: "A" | "B" | "SINGLE";
  readonly score: number;
  readonly rubric_version: string;
  readonly submitted_at_epoch_ms: number;
}

export interface ThresholdRecord {
  readonly threshold_id: string;
  readonly gate_id: TestbenchGateId;
  readonly region_code: RegionCode;
  readonly metric_name: string;
  readonly value: number;
  readonly unit_label: string;
  readonly status: "pending_calibration" | "proposed" | "active" | "superseded";
  readonly calibration_report_ref: string | null;
  readonly effective_at_epoch_ms: number;
  readonly approved_by: string | null;
  readonly previous_value: number | null;
}

export interface ReconciliationSubmitRequest {
  readonly region_code: RegionCode;
  readonly period_month: string;
  readonly actual_vendor_bill_micros: number;
  readonly prod_ttfa_p95_ms: number;
  readonly actor_id: string;
}

export interface ReconciliationReport {
  readonly recon_id: string;
  readonly region_code: RegionCode;
  readonly period_month: string;
  readonly modeled_cost_micros: number;
  readonly actual_vendor_bill_micros: number;
  readonly cost_delta_ratio: number;
  readonly testbench_ttfa_p95_ms: number;
  readonly prod_ttfa_p95_ms: number;
  readonly latency_delta_ratio: number;
  readonly drift_alert_triggered: boolean;
  readonly recompute_suggested: boolean;
  readonly created_at_epoch_ms: number;
}

export type CostModelCategory = "text_gen" | "translate" | "tts_standard" | "tts_neural";

export interface BudgetLedgerEntry {
  readonly ledger_id: string;
  readonly region_code: RegionCode;
  readonly suite_run_id: string | null;
  readonly run_id: string;
  readonly vendor_id: string;
  readonly model_category: CostModelCategory;
  readonly cost_micros: number;
  readonly debit_mc: number;
  readonly currency: CurrencyCode;
  readonly recorded_at_epoch_ms: number;
}

export interface BudgetOverrideRequest {
  readonly region_code: RegionCode;
  readonly run_max_micros: number;
  readonly suite_max_micros: number;
  readonly day_max_micros: number;
  readonly currency: CurrencyCode;
  readonly ttl_hours: number;
  readonly reason: string;
  readonly requested_by: string;
  readonly approved_by: string;
}

export interface BudgetOverrideRecord {
  readonly override_id: string;
  readonly region_code: RegionCode;
  readonly run_max_micros: number;
  readonly suite_max_micros: number;
  readonly day_max_micros: number;
  readonly currency: CurrencyCode;
  readonly status: "active" | "expired" | "revoked";
  readonly reason: string;
  readonly requested_by: string;
  readonly approved_by: string;
  readonly created_at_epoch_ms: number;
  readonly expires_at_epoch_ms: number;
}

export interface CostBreakdownBucket {
  readonly model_category: CostModelCategory;
  readonly tier_code: "FREE" | "PLUS" | "PRO";
  readonly cost_micros: number;
  readonly debit_mc: number;
  readonly audio_duration_sec: number;
  readonly post_count: number;
}

export interface CostBreakdownReport {
  readonly region_code: RegionCode;
  readonly pricing_config_version: string;
  readonly currency: CurrencyCode;
  readonly total_cost_micros: number;
  readonly cost_per_audio_min_micros: number;
  readonly cost_per_post_micros: number;
  readonly avg_debit_mc_per_post: number;
  readonly cost_to_debit_ratio: number;
  readonly buckets: readonly CostBreakdownBucket[];
}

export interface TestbenchFixtureSummary {
  readonly fixture_id: string;
  readonly category: string;
  readonly source_kind: "synthetic" | "public_verified" | "user_repro";
  readonly region_codes: readonly RegionCode[];
  readonly tags: readonly string[];
  readonly git_ref_sha: string;
  readonly has_expected_result: boolean;
  readonly expires_at_epoch_ms: number | null;
  readonly origin_ticket_id: string | null;
  readonly prod_repro_verified: boolean;
  readonly read_only: true;
}

export interface SamplePackGenerateRequest {
  readonly fixture_id: string;
  readonly region_code: RegionCode;
  readonly target_lang: TargetLanguageCode;
  readonly git_sha: string;
  readonly config_version: string;
  readonly actor_id: string;
}

export interface SamplePackRecord {
  readonly pack_id: string;
  readonly fixture_id: string;
  readonly region_code: RegionCode;
  readonly target_lang: TargetLanguageCode;
  readonly status: "pending_checks" | "ready" | "rejected";
  readonly moderation_passed: boolean;
  readonly g10_label_passed: boolean;
  readonly g11_loudness_passed: boolean;
  readonly integrated_lufs: number;
  readonly true_peak_dbtp: number;
  readonly signature_jws: string | null;
  readonly pack_sha256: string;
  readonly size_bytes: number;
  readonly git_sha: string;
  readonly config_version: string;
  readonly created_at_epoch_ms: number;
}

export interface QualEfficiencyRecord {
  readonly eval_id: string;
  readonly fixture_id: string;
  readonly region_code: RegionCode;
  readonly key_points_total: number;
  readonly key_points_covered: number;
  readonly program_duration_sec: number;
  readonly baseline_linear_duration_sec: number;
  readonly info_gain_ratio: number;
  readonly non_gating: true;
  readonly evaluated_at_epoch_ms: number;
}

export type TestbenchAuditAction =
  | "live_vendor_run"
  | "waiver_request"
  | "waiver_decision"
  | "budget_override"
  | "review_task_create"
  | "review_score_submit"
  | "failure_claim"
  | "failure_triage"
  | "failure_close"
  | "threshold_approve"
  | "sample_pack_sign"
  | "client_results_import"
  | "reconciliation_import";

export interface TestbenchAuditEntry {
  readonly audit_id: string;
  readonly actor_id: string;
  readonly actor_role: TestbenchRole;
  readonly action: TestbenchAuditAction;
  readonly region_code: RegionCode;
  readonly target_id: string;
  readonly reason: string;
  readonly detail_redacted: Readonly<Record<string, unknown>>;
  readonly retention_hours: number;
  readonly created_at_epoch_ms: number;
  readonly retention_expires_at_epoch_ms: number;
}

export interface OpsRequestContext {
  readonly activeRole: TestbenchRole;
  readonly regionCode: RegionCode;
}

export class OpsApiError extends Error {
  readonly status: number;
  readonly errorCode: string;

  constructor(status: number, errorCode: string, message: string) {
    super(message);
    this.status = status;
    this.errorCode = errorCode;
  }
}

export interface GatesDashboardTrendPoint {
  readonly date_label: string;
  readonly region_code: RegionCode;
  readonly pass_rate: number;
  readonly ttfa_p95_ms: number;
  readonly suite_run_id: string;
}

export interface GatesDashboardResponse {
  readonly region_code: RegionCode;
  readonly gates: readonly TestbenchGateResultRecord[];
  readonly enabled_regions?: readonly RegionCode[];
  readonly latest_release_by_region?: Readonly<
    Partial<Record<RegionCode, TestbenchSuiteRunRecord | null>>
  >;
  readonly trend_30d?: readonly GatesDashboardTrendPoint[];
}

export interface GateStatusQueryParams {
  readonly commit?: string;
  readonly build?: string;
  readonly config?: string;
  readonly regionCode?: RegionCode;
}

export interface GateStatusSummaryDto {
  readonly overall_conclusion: "pass" | "fail" | "incomplete";
  readonly release_allowed: boolean;
  readonly enabled_regions: readonly RegionCode[];
  readonly attestations_by_region: Readonly<
    Record<RegionCode, SignedGateAttestationV1Record | null>
  >;
  readonly blocked_reasons: readonly string[];
  readonly checked_at_epoch_ms: number;
}

export interface AttestationIssueInput {
  readonly subject_kind: "config" | "server" | "ios_build";
  readonly version: string;
  readonly commit: string;
  readonly build_number?: string;
  readonly region_code: RegionCode;
  readonly suite_name: TestbenchSuiteName;
  readonly evidence_mode: EvidenceLevel;
}

export interface ThresholdDistributionBucket {
  readonly bucket_label: string;
  readonly count: number;
}

export interface ThresholdDashboardItem extends ThresholdRecord {
  readonly p50_value?: number;
  readonly p90_value?: number;
  readonly p95_value?: number;
  readonly p99_value?: number;
  readonly suggested_value?: number;
  readonly distribution?: readonly ThresholdDistributionBucket[];
}

export interface RecordingRerecordReport {
  readonly rerecorded_count: number;
  readonly diff_summary: string;
  readonly diff_patch: string;
  readonly diff_sha256: string;
  readonly recorded_at_epoch_ms: number;
}

export interface BaselinesListResponse {
  readonly items: readonly BaselineRecord[];
  readonly alerts?: readonly RegressionAlert[];
}

export interface SuiteDetailResponse {
  readonly suite_run: TestbenchSuiteRunRecord;
  readonly gates: readonly TestbenchGateResultRecord[];
  readonly failed_runs?: readonly {
    readonly fixture_id: string;
    readonly run_id: string;
    readonly gate_id: TestbenchGateId;
  }[];
}

export interface ReviewListResponse {
  readonly items: readonly ReviewTaskRecord[];
  readonly scores_by_task?: Readonly<Record<string, readonly ReviewScoreRecord[]>>;
}

function buildHeaders(ctx: OpsRequestContext, hasBody: boolean): HeadersInit {
  return {
    "x-tb-role": ctx.activeRole,
    "x-tb-region": ctx.regionCode,
    ...(hasBody ? { "content-type": "application/json" } : {}),
  };
}

async function parseOpsResponse<T>(res: Response): Promise<T> {
  const rawText = await res.text();
  const parsed = rawText.trim().length > 0 ? (JSON.parse(rawText) as unknown) : {};
  if (!res.ok) {
    const errObj = (typeof parsed === "object" && parsed !== null ? parsed : {}) as {
      error_code?: string;
      message?: string;
    };
    const code = errObj.error_code ?? `HTTP_${res.status}`;
    const msg = scrubSecretStrings(errObj.message ?? "请求失败");
    throw new OpsApiError(res.status, code, msg);
  }
  return parsed as T;
}

async function requestJson<T>(
  path: string,
  ctx: OpsRequestContext,
  init?: { readonly method?: "GET" | "POST"; readonly body?: unknown },
): Promise<T> {
  const hasBody = init?.body !== undefined;
  const res = await fetch(path, {
    method: init?.method ?? "GET",
    headers: buildHeaders(ctx, hasBody),
    ...(hasBody ? { body: JSON.stringify(init.body) } : {}),
  });
  return parseOpsResponse<T>(res);
}

async function requestWithFallback<T>(
  primaryPath: string,
  fallbackPath: string,
  ctx: OpsRequestContext,
  init?: { readonly method?: "GET" | "POST"; readonly body?: unknown },
): Promise<T> {
  try {
    return await requestJson<T>(primaryPath, ctx, init);
  } catch (err) {
    if (err instanceof OpsApiError && err.status === 404) {
      return requestJson<T>(fallbackPath, ctx, init);
    }
    throw err;
  }
}

function buildQueryString(params: Record<string, string | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v.trim().length > 0) {
      sp.set(k, v.trim());
    }
  }
  const encoded = sp.toString();
  return encoded.length > 0 ? `?${encoded}` : "";
}

export async function listSuites(
  ctx: OpsRequestContext,
): Promise<readonly TestbenchSuiteRunRecord[]> {
  const res = await requestWithFallback<{ readonly items: readonly TestbenchSuiteRunRecord[] }>(
    "/api/suites",
    "/api/v1/suites",
    ctx,
  );
  return res.items;
}

export async function getSuiteDetail(
  suiteRunId: string,
  ctx: OpsRequestContext,
): Promise<SuiteDetailResponse> {
  return requestWithFallback<SuiteDetailResponse>(
    `/api/suites/${encodeURIComponent(suiteRunId)}`,
    `/api/v1/suites/${encodeURIComponent(suiteRunId)}`,
    ctx,
  );
}

export async function launchSuiteRun(
  suiteName: TestbenchSuiteName,
  payload: {
    readonly region_code: RegionCode;
    readonly env_mode: "local" | "staging";
    readonly evidence_mode: EvidenceLevel;
    readonly git_sha: string;
    readonly config_version: string;
  },
  ctx: OpsRequestContext,
): Promise<TestbenchSuiteRunRecord> {
  const res = await requestJson<
    { readonly suite_run?: TestbenchSuiteRunRecord } & TestbenchSuiteRunRecord
  >(`/api/suites/${encodeURIComponent(suiteName)}/run`, ctx, { method: "POST", body: payload });
  return res.suite_run ?? res;
}

export async function cancelSuiteRun(
  runId: string,
  ctx: OpsRequestContext,
): Promise<TestbenchSuiteRunRecord> {
  const res = await requestJson<
    { readonly suite_run?: TestbenchSuiteRunRecord } & TestbenchSuiteRunRecord
  >(`/api/suites/${encodeURIComponent(runId)}/cancel`, ctx, { method: "POST", body: {} });
  return res.suite_run ?? res;
}

export async function fetchGatesDashboard(ctx: OpsRequestContext): Promise<GatesDashboardResponse> {
  return requestWithFallback<GatesDashboardResponse>(
    "/api/gates/dashboard",
    "/api/v1/gates/dashboard",
    ctx,
  );
}

export async function runGatesSuite(
  input: { readonly region: RegionCode; readonly suite: GateSuiteName },
  ctx: OpsRequestContext,
): Promise<GatesReportDto> {
  return requestJson<GatesReportDto>("/api/gates/run", ctx, { method: "POST", body: input });
}

export async function queryAttestations(
  query: GateStatusQueryParams,
  ctx: OpsRequestContext,
): Promise<readonly SignedGateAttestationV1Record[]> {
  const qs = buildQueryString({
    commit: query.commit,
    build: query.build,
    config: query.config,
    region_code: query.regionCode,
  });
  const res = await requestWithFallback<{
    readonly items: readonly SignedGateAttestationV1Record[];
  }>(`/api/attestations${qs}`, `/api/v1/attestations${qs}`, ctx);
  return res.items;
}

export async function queryGateStatus(
  query: GateStatusQueryParams,
  ctx: OpsRequestContext,
): Promise<GateStatusSummaryDto> {
  const qs = buildQueryString({
    commit: query.commit,
    build: query.build,
    config: query.config,
    region_code: query.regionCode,
  });
  return requestWithFallback<GateStatusSummaryDto>(
    `/api/gate-status${qs}`,
    `/api/v1/gate-status${qs}`,
    ctx,
  );
}

export async function issueAttestationV1(
  input: AttestationIssueInput,
  ctx: OpsRequestContext,
): Promise<SignedGateAttestationV1Record> {
  const res = await requestWithFallback<
    { readonly attestation?: SignedGateAttestationV1Record } & SignedGateAttestationV1Record
  >("/api/attestations/issue", "/api/v1/attestations/issue", ctx, {
    method: "POST",
    body: input,
  });
  return res.attestation ?? res;
}

export async function listClientResults(
  ctx: OpsRequestContext,
): Promise<readonly ClientResultsRecord[]> {
  const res = await requestWithFallback<{ readonly items: readonly ClientResultsRecord[] }>(
    "/api/client-results",
    "/api/v1/client-results",
    ctx,
  );
  return res.items;
}

export async function importClientResults(
  input: ClientResultsImportRequest,
  ctx: OpsRequestContext,
): Promise<ClientResultsRecord> {
  const res = await requestWithFallback<{ readonly client_result: ClientResultsRecord }>(
    "/api/client-results",
    "/api/v1/client-results",
    ctx,
    { method: "POST", body: input },
  );
  return res.client_result;
}

export async function listFailures(ctx: OpsRequestContext): Promise<readonly FailureRecord[]> {
  const res = await requestJson<{ readonly items: readonly FailureRecord[] }>(
    "/api/v1/failures",
    ctx,
  );
  return res.items;
}

export async function claimFailure(
  failureId: string,
  actorId: string,
  ctx: OpsRequestContext,
): Promise<FailureRecord> {
  const res = await requestJson<{ readonly failure: FailureRecord }>(
    `/api/v1/failures/${encodeURIComponent(failureId)}/claim`,
    ctx,
    { method: "POST", body: { actor_id: actorId } },
  );
  return res.failure;
}

export async function triageFailure(
  failureId: string,
  input: { readonly actor_id: string; readonly category: FailureCategory; readonly note: string },
  ctx: OpsRequestContext,
): Promise<FailureRecord> {
  const res = await requestJson<{ readonly failure: FailureRecord }>(
    `/api/v1/failures/${encodeURIComponent(failureId)}/triage`,
    ctx,
    { method: "POST", body: input },
  );
  return res.failure;
}

export async function closeFailure(
  failureId: string,
  input: {
    readonly actor_id: string;
    readonly fix_commit_sha: string;
    readonly retest_run_id: string;
    readonly approver_id?: string;
  },
  ctx: OpsRequestContext,
): Promise<FailureRecord> {
  const res = await requestJson<{ readonly failure: FailureRecord }>(
    `/api/v1/failures/${encodeURIComponent(failureId)}/close`,
    ctx,
    { method: "POST", body: input },
  );
  return res.failure;
}

export async function listWaivers(ctx: OpsRequestContext): Promise<readonly WaiverRecord[]> {
  const res = await requestJson<{ readonly items: readonly WaiverRecord[] }>(
    "/api/v1/waivers",
    ctx,
  );
  return res.items;
}

export async function createWaiver(
  input: Omit<WaiverCreateRequest, "gate_id"> & { readonly gate_id: TestbenchGateId },
  ctx: OpsRequestContext,
): Promise<WaiverRecord> {
  const res = await requestJson<{ readonly waiver: WaiverRecord }>("/api/v1/waivers", ctx, {
    method: "POST",
    body: input,
  });
  return res.waiver;
}

export async function decideWaiver(
  waiverId: string,
  input: WaiverDecisionRequest,
  ctx: OpsRequestContext,
): Promise<WaiverRecord> {
  const res = await requestJson<{ readonly waiver: WaiverRecord }>(
    `/api/v1/waivers/${encodeURIComponent(waiverId)}/decision`,
    ctx,
    { method: "POST", body: input },
  );
  return res.waiver;
}

export async function listBaselines(ctx: OpsRequestContext): Promise<BaselinesListResponse> {
  return requestJson<BaselinesListResponse>("/api/v1/baselines", ctx);
}

export async function listRecordings(ctx: OpsRequestContext): Promise<readonly RecordingRecord[]> {
  const res = await requestJson<{ readonly items: readonly RecordingRecord[] }>(
    "/api/v1/recordings",
    ctx,
  );
  return res.items;
}

export async function triggerMonthlyRerecord(
  ctx: OpsRequestContext,
): Promise<RecordingRerecordReport> {
  return requestWithFallback<RecordingRerecordReport>(
    "/api/v1/recordings/rerecord",
    "/api/recordings/rerecord",
    ctx,
    { method: "POST", body: { region_code: ctx.regionCode } },
  );
}

export async function listReviewTasks(ctx: OpsRequestContext): Promise<ReviewListResponse> {
  return requestJson<ReviewListResponse>("/api/v1/reviews", ctx);
}

export async function createReviewTask(
  input: ReviewTaskCreateRequest,
  ctx: OpsRequestContext,
): Promise<ReviewTaskRecord> {
  const res = await requestJson<{ readonly task: ReviewTaskRecord }>("/api/v1/reviews", ctx, {
    method: "POST",
    body: input,
  });
  return res.task;
}

export async function submitReviewScore(
  taskId: string,
  input: ReviewScoreSubmitRequest,
  ctx: OpsRequestContext,
): Promise<{ readonly score: ReviewScoreRecord; readonly task?: ReviewTaskRecord }> {
  return requestJson<{ readonly score: ReviewScoreRecord; readonly task?: ReviewTaskRecord }>(
    `/api/v1/reviews/${encodeURIComponent(taskId)}/scores`,
    ctx,
    { method: "POST", body: input },
  );
}

export async function listThresholds(
  ctx: OpsRequestContext,
): Promise<readonly ThresholdDashboardItem[]> {
  const res = await requestJson<{ readonly items: readonly ThresholdDashboardItem[] }>(
    "/api/v1/thresholds",
    ctx,
  );
  return res.items;
}

export async function runThresholdCalibration(
  thresholdId: string,
  ctx: OpsRequestContext,
): Promise<ThresholdDashboardItem> {
  const res = await requestJson<{ readonly threshold: ThresholdDashboardItem }>(
    `/api/v1/thresholds/${encodeURIComponent(thresholdId)}/calibrate`,
    ctx,
    { method: "POST", body: { region_code: ctx.regionCode } },
  );
  return res.threshold;
}

export async function approveThreshold(
  thresholdId: string,
  input: {
    readonly proposed_value: number;
    readonly calibration_report_ref: string;
    readonly approver_id: string;
  },
  ctx: OpsRequestContext,
): Promise<ThresholdDashboardItem> {
  const res = await requestJson<{ readonly threshold: ThresholdDashboardItem }>(
    `/api/v1/thresholds/${encodeURIComponent(thresholdId)}/approve`,
    ctx,
    { method: "POST", body: input },
  );
  return res.threshold;
}

export async function listReconciliations(
  ctx: OpsRequestContext,
): Promise<readonly ReconciliationReport[]> {
  const res = await requestJson<{ readonly items: readonly ReconciliationReport[] }>(
    "/api/v1/reconciliation",
    ctx,
  );
  return res.items;
}

export async function submitReconciliation(
  input: ReconciliationSubmitRequest,
  ctx: OpsRequestContext,
): Promise<ReconciliationReport> {
  const res = await requestJson<{ readonly reconciliation: ReconciliationReport }>(
    "/api/v1/reconciliation",
    ctx,
    { method: "POST", body: input },
  );
  return res.reconciliation;
}

export async function fetchCostBreakdown(ctx: OpsRequestContext): Promise<CostBreakdownReport> {
  return requestJson<CostBreakdownReport>("/api/v1/cost/breakdown", ctx);
}

export async function listBudgetLedger(
  ctx: OpsRequestContext,
): Promise<readonly BudgetLedgerEntry[]> {
  const res = await requestJson<{ readonly items: readonly BudgetLedgerEntry[] }>(
    "/api/v1/budget/ledger",
    ctx,
  );
  return res.items;
}

export async function listBudgetOverrides(
  ctx: OpsRequestContext,
): Promise<readonly BudgetOverrideRecord[]> {
  const res = await requestJson<{ readonly items: readonly BudgetOverrideRecord[] }>(
    "/api/v1/budget/overrides",
    ctx,
  );
  return res.items;
}

export async function createBudgetOverride(
  input: BudgetOverrideRequest,
  ctx: OpsRequestContext,
): Promise<BudgetOverrideRecord> {
  const res = await requestJson<{ readonly override: BudgetOverrideRecord }>(
    "/api/v1/budget/overrides",
    ctx,
    { method: "POST", body: input },
  );
  return res.override;
}

export async function listAuthorizedSampleFixtures(
  ctx: OpsRequestContext,
): Promise<readonly TestbenchFixtureSummary[]> {
  const res = await requestWithFallback<{ readonly items: readonly TestbenchFixtureSummary[] }>(
    "/api/fixtures",
    "/api/v1/fixtures",
    ctx,
  );
  return res.items;
}

export async function listSamplePacks(
  ctx: OpsRequestContext,
): Promise<readonly SamplePackRecord[]> {
  const res = await requestJson<{ readonly items: readonly SamplePackRecord[] }>(
    "/api/v1/sample-packs",
    ctx,
  );
  return res.items;
}

export async function generateSamplePack(
  input: SamplePackGenerateRequest,
  ctx: OpsRequestContext,
): Promise<SamplePackRecord> {
  const res = await requestJson<{ readonly sample_pack: SamplePackRecord }>(
    "/api/v1/sample-packs",
    ctx,
    { method: "POST", body: input },
  );
  return res.sample_pack;
}

export async function listQualEfficiency(
  ctx: OpsRequestContext,
): Promise<readonly QualEfficiencyRecord[]> {
  const res = await requestJson<{ readonly items: readonly QualEfficiencyRecord[] }>(
    "/api/v1/qual",
    ctx,
  );
  return res.items;
}

export async function listAuditEntries(
  ctx: OpsRequestContext,
): Promise<readonly TestbenchAuditEntry[]> {
  const res = await requestJson<{ readonly items: readonly TestbenchAuditEntry[] }>(
    "/api/v1/audit",
    ctx,
  );
  return res.items;
}
