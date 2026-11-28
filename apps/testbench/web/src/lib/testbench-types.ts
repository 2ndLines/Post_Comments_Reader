export type TestbenchAppEnv = "local" | "staging";
export type RegionCode = "CN-Region" | "Global-Region";
export type EvidenceLevel = "MOCK" | "REPLAY" | "LIVE" | "DEVICE";
export type GateSuiteName = "smoke" | "nightly" | "release";
export type TestbenchRole = "tb-viewer" | "tb-dev" | "tb-reviewer" | "tb-approver";

export type TestbenchPageId =
  | "single-run"
  | "run-detail"
  | "run-history"
  | "suites"
  | "compare"
  | "fixtures"
  | "calibration"
  | "vendors"
  | "gates"
  | "attestations"
  | "client-results"
  | "failures"
  | "waivers"
  | "baselines"
  | "recordings"
  | "reviews"
  | "thresholds"
  | "reconciliation"
  | "cost"
  | "sample-packs"
  | "qual"
  | "audit";

export type PipelineStage =
  | "canonicalize"
  | "rerank"
  | "moderation"
  | "director"
  | "tts_sanitize"
  | "tts_synthesize"
  | "audio_postproc";
export type StageTraceStatus = "COMPLETED" | "BLOCKED" | "SKIPPED" | "FAILED";

export interface RunnerHealthInfo {
  readonly status: string;
  readonly service: string;
  readonly app_env: TestbenchAppEnv;
  readonly region_code: RegionCode;
  readonly capabilities: {
    readonly inspect: boolean;
    readonly e2e: boolean;
    readonly prompt_override: boolean;
    readonly prompt_compare: boolean;
    readonly draft_vendor_probe: boolean;
    readonly export_to_config: boolean;
  };
}

export interface StageTraceItem {
  readonly stage: PipelineStage;
  readonly status: StageTraceStatus;
  readonly duration_ms: number;
  readonly input_summary: Readonly<Record<string, unknown>>;
  readonly output_summary: Readonly<Record<string, unknown>>;
  readonly metrics: Readonly<Record<string, number>>;
  readonly blocked_reason: string | null;
}

export interface InspectRunReportDto {
  readonly run_id: string;
  readonly caller_source: string;
  readonly ephemeral_task_id: string;
  readonly region_code: RegionCode;
  readonly status: "COMPLETED" | "STOPPED_AT_HOOK" | "BLOCKED" | "ABORTED";
  readonly stopped_at: PipelineStage | null;
  readonly blocked_reason: string | null;
  readonly total_duration_ms: number;
  readonly stages: readonly StageTraceItem[];
}

export type AsrDiffOp = "equal" | "insert" | "delete" | "substitute";

export interface AsrDiffHunkDto {
  readonly op: AsrDiffOp;
  readonly expected: string;
  readonly actual: string;
}

export interface AsrBackcheckReportDto {
  readonly engine_id: string;
  readonly transcription_latency_ms: number;
  readonly normalized_expected: string;
  readonly normalized_actual: string;
  readonly expected_chars: number;
  readonly actual_chars: number;
  readonly edit_distance: number;
  readonly cer: number;
  readonly max_cer: number;
  readonly passed: boolean;
  readonly diff_hunks: readonly AsrDiffHunkDto[];
}

export interface VoiceRecommendationDto {
  readonly voice_id: string;
  readonly provider_id: string;
  readonly resolved_voice_id: string;
  readonly target_lang: string;
  readonly previous_gain_db: number;
  readonly measured_lufs: number;
  readonly measured_true_peak_dbtp: number;
  readonly raw_gain_db: number;
  readonly recommended_gain_db: number;
  readonly clamped: boolean;
  readonly peak_limit_dbtp: number;
  readonly projected_true_peak_dbtp: number;
  readonly true_peak_overshoot: boolean;
  readonly limiter_engaged: boolean;
}

export interface VoiceCalibrationReportDto {
  readonly region_code: RegionCode;
  readonly export_relative_path: string;
  readonly can_export_local: boolean;
  readonly target_loudness_lufs: number;
  readonly max_peak_limit_dbtp: number;
  readonly updated_yaml: string;
  readonly diff_patch: string;
  readonly updated_yaml_sha256: string;
  readonly recommendations: readonly VoiceRecommendationDto[];
  readonly unmatched_samples: readonly {
    readonly voice_id: string;
    readonly resolved_voice_id: string;
  }[];
}

export interface BudgetTierDto {
  readonly used_micros: number;
  readonly cap_micros: number;
  readonly remaining_micros: number;
}

export interface GateCheckDto {
  readonly gate_id: string;
  readonly required: boolean;
  readonly passed: boolean;
  readonly metric_value: number;
  readonly threshold: number;
  readonly detail: string;
}

export interface MustFailCanaryDto {
  readonly fixture_id: string;
  readonly expected_gate: string;
  readonly expected_error_code: string;
  readonly observed_error_code: string | null;
  readonly caught: boolean;
  readonly detail: string;
}

export interface GatesReportDto {
  readonly run_id: string;
  readonly suite_id: GateSuiteName;
  readonly region: RegionCode;
  readonly git_sha: string;
  readonly config_version: string;
  readonly evidence_level: EvidenceLevel;
  readonly report_sha256: string;
  readonly all_required_gates_passed: boolean;
  readonly must_fail_canary_count: number;
  readonly must_fail_caught_count: number;
  readonly must_fail_catch_rate: number;
  readonly budget_exceeded: boolean;
  readonly budget_breached_tier: string | null;
  readonly cost_micros: number;
  readonly duration_ms: number;
  readonly attestation_jws: string | null;
  readonly attestation_sha256: string | null;
  readonly budget_snapshot: {
    readonly run: BudgetTierDto;
    readonly suite: BudgetTierDto;
    readonly day: BudgetTierDto;
  };
  readonly gates: readonly GateCheckDto[];
  readonly canaries: readonly MustFailCanaryDto[];
}
