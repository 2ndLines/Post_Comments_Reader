import { z } from "zod";
import {
  CurrencyCodeSchema,
  EvidenceModeSchema,
  RegionCodeSchema,
  Sha256HexSchema,
  TargetLanguageCodeSchema,
  TierCodeSchema,
} from "./common.ts";

export const TestbenchEnvModeSchema = z.enum(["local", "staging"]);
export type TestbenchEnvMode = z.infer<typeof TestbenchEnvModeSchema>;

export const TestbenchRoleSchema = z.enum(["tb-viewer", "tb-dev", "tb-reviewer", "tb-approver"]);
export type TestbenchRole = z.infer<typeof TestbenchRoleSchema>;

export const TestbenchRunKindSchema = z.enum(["inspect", "e2e", "suite"]);
export type TestbenchRunKind = z.infer<typeof TestbenchRunKindSchema>;

export const TestbenchRunModeSchema = z.enum(["inspect", "e2e", "suite", "account_scenario"]);
export type TestbenchRunMode = z.infer<typeof TestbenchRunModeSchema>;

export const PipelineStepNameSchema = z.enum([
  "clean",
  "language_route",
  "rerank",
  "translate",
  "script",
  "moderation",
  "tts_sanitize",
  "voice_assign",
  "tts_synth",
  "audio_postproc",
]);
export type PipelineStepName = z.infer<typeof PipelineStepNameSchema>;

export const TestbenchSuiteNameSchema = z.enum(["smoke", "pr", "release", "nightly"]);
export type TestbenchSuiteName = z.infer<typeof TestbenchSuiteNameSchema>;

export const TestbenchGateIdSchema = z.enum([
  "G1",
  "G2",
  "G3",
  "G4",
  "G5",
  "G6",
  "G7",
  "G8",
  "G9",
  "G10",
  "G11",
  "G12",
  "G13",
  "G14",
  "G15",
  "G16",
]);
export type TestbenchGateId = z.infer<typeof TestbenchGateIdSchema>;

export const WAIVABLE_GATE_IDS = ["G6", "G8", "G11", "G15"] as const;
export const WaivableGateIdSchema = z.enum(WAIVABLE_GATE_IDS);
export type WaivableGateId = z.infer<typeof WaivableGateIdSchema>;

export const GateConclusionSchema = z.enum(["pass", "fail", "incomplete", "waived", "skipped"]);
export type GateConclusion = z.infer<typeof GateConclusionSchema>;

export const TestbenchBudgetLimitsBaseSchema = z
  .object({
    run_max_micros: z.number().int().min(1),
    suite_max_micros: z.number().int().min(1),
    day_max_micros: z.number().int().min(1),
    currency: CurrencyCodeSchema,
  })
  .strict();

export const TestbenchBudgetLimitsSchema = TestbenchBudgetLimitsBaseSchema.superRefine(
  (val, ctx) => {
    if (val.run_max_micros > val.suite_max_micros) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "run_max_micros must not exceed suite_max_micros",
      });
    }
    if (val.suite_max_micros > val.day_max_micros) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: "suite_max_micros must not exceed day_max_micros",
      });
    }
  },
);
export type TestbenchBudgetLimits = z.infer<typeof TestbenchBudgetLimitsSchema>;

export const TestbenchRunRequestBaseSchema = z
  .object({
    run_kind: TestbenchRunKindSchema,
    env_mode: TestbenchEnvModeSchema,
    region_code: RegionCodeSchema,
    evidence_mode: EvidenceModeSchema,
    fixture_id: z.string().min(1).max(128).optional(),
    suite_name: TestbenchSuiteNameSchema.optional(),
    stop_at_step: PipelineStepNameSchema.optional(),
    budget_limits: TestbenchBudgetLimitsSchema,
    config_override_ref: z.string().min(1).max(128).optional(),
  })
  .strict();

export const TestbenchRunRequestSchema = TestbenchRunRequestBaseSchema.superRefine((val, ctx) => {
  if (val.env_mode === "staging" && val.config_override_ref !== undefined) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: "config_override_ref is strictly forbidden in staging mode",
    });
  }
});
export type TestbenchRunRequest = z.infer<typeof TestbenchRunRequestSchema>;

export const TestbenchStepTraceSchema = z
  .object({
    step_name: PipelineStepNameSchema,
    evidence_mode: EvidenceModeSchema,
    latency_ms: z.number().int().min(0),
    provider_id: z.string().min(1).max(64).nullable(),
    model_id: z.string().min(1).max(128).nullable(),
    cost_micros: z.number().int().min(0),
    passed: z.boolean(),
  })
  .strict();
export type TestbenchStepTrace = z.infer<typeof TestbenchStepTraceSchema>;

export const TestbenchRunReportSchema = z
  .object({
    run_id: z.string().min(4).max(128),
    run_kind: TestbenchRunKindSchema,
    env_mode: TestbenchEnvModeSchema,
    region_code: RegionCodeSchema,
    evidence_mode: EvidenceModeSchema,
    git_sha: z.string().regex(/^[0-9a-f]{40}$/),
    config_version: z.string().min(1).max(64),
    total_latency_ms: z.number().int().min(0),
    total_cost_micros: z.number().int().min(0),
    passed: z.boolean(),
    must_fail_catch_rate: z.number().min(0).max(1),
    steps: z.array(TestbenchStepTraceSchema),
    report_sha256: Sha256HexSchema,
  })
  .strict();
export type TestbenchRunReport = z.infer<typeof TestbenchRunReportSchema>;

export const GateAttestationPayloadSchema = z
  .object({
    attestation_version: z.literal("1"),
    issuer: z.string().min(1).max(128),
    git_sha: z.string().regex(/^[0-9a-f]{40}$/),
    config_version: z.string().min(1).max(64),
    region_code: RegionCodeSchema,
    suite_name: TestbenchSuiteNameSchema,
    evidence_mode: EvidenceModeSchema,
    report_sha256: Sha256HexSchema,
    must_fail_caught_count: z.number().int().min(0),
    must_fail_total_count: z.number().int().min(1),
    all_required_gates_passed: z.boolean(),
    issued_at_epoch_ms: z.number().int().min(0),
    expires_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type GateAttestationPayload = z.infer<typeof GateAttestationPayloadSchema>;

export const SignedGateAttestationSchema = z
  .object({
    jws_compact: z.string().regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
    payload: GateAttestationPayloadSchema,
  })
  .strict();
export type SignedGateAttestation = z.infer<typeof SignedGateAttestationSchema>;

// --- v1.3 Extended Testbench Contracts ---

export const RunStatusSchema = z.enum([
  "queued",
  "running",
  "completed",
  "stopped_at_step",
  "blocked",
  "failed",
  "aborted",
  "budget_exceeded",
]);
export type RunStatus = z.infer<typeof RunStatusSchema>;

export const TestbenchRunRecordSchema = z
  .object({
    run_id: z.string().min(1).max(128),
    run_kind: TestbenchRunModeSchema,
    env_mode: TestbenchEnvModeSchema,
    region_code: RegionCodeSchema,
    evidence_mode: EvidenceModeSchema,
    suite_run_id: z.string().min(1).max(128).nullable(),
    fixture_id: z.string().min(1).max(128).nullable(),
    stop_at_step: PipelineStepNameSchema.nullable(),
    git_sha: z.string().regex(/^[0-9a-f]{7,40}$/i),
    config_version: z.string().min(1).max(64),
    status: RunStatusSchema,
    ephemeral_task_id: z.string().min(1).max(128),
    started_at_epoch_ms: z.number().int().min(0),
    finished_at_epoch_ms: z.number().int().min(0).nullable(),
    duration_ms: z.number().int().min(0),
    cost_micros: z.number().int().min(0),
    retention_expires_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type TestbenchRunRecord = z.infer<typeof TestbenchRunRecordSchema>;

export const TestbenchRunStepRecordSchema = z
  .object({
    step_id: z.string().min(1).max(128),
    run_id: z.string().min(1).max(128),
    step_name: PipelineStepNameSchema,
    seq: z.number().int().min(0),
    status: RunStatusSchema,
    provider_id: z.string().min(1).max(64).nullable(),
    model_id: z.string().min(1).max(128).nullable(),
    duration_ms: z.number().int().min(0),
    cost_micros: z.number().int().min(0),
    input_summary: z.record(z.string(), z.unknown()),
    output_summary: z.record(z.string(), z.unknown()),
    error_code: z.string().min(1).max(64).nullable(),
    error_message: z.string().max(500).nullable(),
  })
  .strict();
export type TestbenchRunStepRecord = z.infer<typeof TestbenchRunStepRecordSchema>;

export const RunArtifactKindSchema = z.enum(["audio", "report", "log", "sample_pack", "diff"]);
export type RunArtifactKind = z.infer<typeof RunArtifactKindSchema>;

export const TestbenchRunArtifactRecordSchema = z
  .object({
    artifact_id: z.string().min(1).max(128),
    run_id: z.string().min(1).max(128),
    artifact_key: z.string().min(1).max(128),
    kind: RunArtifactKindSchema,
    object_key: z.string().min(1).max(256),
    size_bytes: z.number().int().min(0),
    sha256: Sha256HexSchema,
    signed_url_ttl_sec: z.number().int().min(1).max(3600),
    meta: z.record(z.string(), z.unknown()),
    created_at_epoch_ms: z.number().int().min(0),
    expires_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type TestbenchRunArtifactRecord = z.infer<typeof TestbenchRunArtifactRecordSchema>;

export const AccountScenarioEventKindSchema = z.enum([
  "app_store_notification",
  "create_job",
  "replay_listen",
  "duplicate_delivery",
  "quota_exhausted",
  "integrity_failure_report",
  "runtime_flag_toggle",
]);
export type AccountScenarioEventKind = z.infer<typeof AccountScenarioEventKindSchema>;

export const AccountScenarioSnapshotSchema = z
  .object({
    step_seq: z.number().int().min(0),
    event_kind: AccountScenarioEventKindSchema,
    tier_code: TierCodeSchema,
    remaining_mc: z.number().int().min(0),
    ledger_delta_mc: z.number().int(),
    matched_expected: z.boolean(),
  })
  .strict();
export type AccountScenarioSnapshot = z.infer<typeof AccountScenarioSnapshotSchema>;

export const SuiteRunStatusSchema = z.enum([
  "queued",
  "running",
  "completed",
  "failed",
  "incomplete",
  "aborted",
  "budget_exceeded",
]);
export type SuiteRunStatus = z.infer<typeof SuiteRunStatusSchema>;

export const TestbenchSuiteRunRequestSchema = z
  .object({
    suite_name: TestbenchSuiteNameSchema,
    region_code: RegionCodeSchema,
    env_mode: TestbenchEnvModeSchema,
    evidence_mode: EvidenceModeSchema,
    git_sha: z.string().regex(/^[0-9a-f]{7,40}$/i),
    config_version: z.string().min(1).max(64),
    compare_with_suite_run_id: z.string().min(1).max(128).optional(),
    budget_limits: TestbenchBudgetLimitsSchema.optional(),
  })
  .strict();
export type TestbenchSuiteRunRequest = z.infer<typeof TestbenchSuiteRunRequestSchema>;

export const TestbenchSuiteRunRecordSchema = z
  .object({
    suite_run_id: z.string().min(1).max(128),
    suite_name: TestbenchSuiteNameSchema,
    region_code: RegionCodeSchema,
    env_mode: TestbenchEnvModeSchema,
    evidence_mode: EvidenceModeSchema,
    git_sha: z.string().regex(/^[0-9a-f]{7,40}$/i),
    config_version: z.string().min(1).max(64),
    status: SuiteRunStatusSchema,
    passed_count: z.number().int().min(0),
    failed_count: z.number().int().min(0),
    incomplete_count: z.number().int().min(0),
    cost_micros: z.number().int().min(0),
    duration_ms: z.number().int().min(0),
    report_sha256: Sha256HexSchema,
    started_at_epoch_ms: z.number().int().min(0),
    finished_at_epoch_ms: z.number().int().min(0).nullable(),
    retention_expires_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type TestbenchSuiteRunRecord = z.infer<typeof TestbenchSuiteRunRecordSchema>;

export const TestbenchVendorCallRecordSchema = z
  .object({
    call_id: z.string().min(1).max(128),
    run_id: z.string().min(1).max(128),
    vendor_id: z.string().min(1).max(64),
    model_id: z.string().min(1).max(128),
    task_kind: z.string().min(1).max(64),
    duration_ms: z.number().int().min(0),
    cost_micros: z.number().int().min(0),
    recorded_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type TestbenchVendorCallRecord = z.infer<typeof TestbenchVendorCallRecordSchema>;

export const TestbenchCompareTargetKindSchema = z.enum(["run", "suite"]);
export type TestbenchCompareTargetKind = z.infer<typeof TestbenchCompareTargetKindSchema>;

export const TestbenchCompareRequestSchema = z
  .object({
    kind: TestbenchCompareTargetKindSchema,
    baseline_id: z.string().min(1).max(128),
    candidate_id: z.string().min(1).max(128),
    export_format: z.enum(["json", "markdown"]).default("json"),
  })
  .strict();
export type TestbenchCompareRequest = z.infer<typeof TestbenchCompareRequestSchema>;

export const TestbenchGateDiffItemSchema = z
  .object({
    gate_id: TestbenchGateIdSchema,
    baseline_conclusion: GateConclusionSchema,
    candidate_conclusion: GateConclusionSchema,
    baseline_metric_value: z.number(),
    candidate_metric_value: z.number(),
  })
  .strict();
export type TestbenchGateDiffItem = z.infer<typeof TestbenchGateDiffItemSchema>;

export const TestbenchCompareResultSchema = z
  .object({
    compare_id: z.string().min(1).max(128),
    kind: TestbenchCompareTargetKindSchema,
    baseline_id: z.string().min(1).max(128),
    candidate_id: z.string().min(1).max(128),
    latency_p50_delta_ms: z.number().int(),
    latency_p95_delta_ms: z.number().int(),
    cost_delta_micros: z.number().int(),
    gate_diffs: z.array(TestbenchGateDiffItemSchema),
    utterance_diff_count: z.number().int().min(0),
    markdown_report: z.string(),
  })
  .strict();
export type TestbenchCompareResult = z.infer<typeof TestbenchCompareResultSchema>;

export const FixtureCategorySchema = z.enum([
  "public",
  "login_required",
  "cross_lang",
  "adversarial",
  "reply_tree",
  "cn_violation",
  "quota",
  "billing",
  "site_snapshots",
  "failover",
  "deletion",
  "samples",
  "repro",
]);
export type FixtureCategory = z.infer<typeof FixtureCategorySchema>;

export const FixtureSourceKindSchema = z.enum(["synthetic", "public_verified", "user_repro"]);
export type FixtureSourceKind = z.infer<typeof FixtureSourceKindSchema>;

export const TestbenchFixtureSummarySchema = z
  .object({
    fixture_id: z.string().min(1).max(128),
    category: FixtureCategorySchema,
    source_kind: FixtureSourceKindSchema,
    region_codes: z.array(RegionCodeSchema).min(1),
    tags: z.array(z.string().min(1).max(64)),
    git_ref_sha: z.string().regex(/^[0-9a-f]{7,40}$/i),
    has_expected_result: z.boolean(),
    expires_at_epoch_ms: z.number().int().min(0).nullable(),
    origin_ticket_id: z.string().min(1).max(64).nullable(),
    prod_repro_verified: z.boolean(),
    read_only: z.literal(true),
  })
  .strict();
export type TestbenchFixtureSummary = z.infer<typeof TestbenchFixtureSummarySchema>;

export const TestbenchGateResultRecordSchema = z
  .object({
    gate_result_id: z.string().min(1).max(128),
    suite_run_id: z.string().min(1).max(128),
    gate_id: TestbenchGateIdSchema,
    region_code: RegionCodeSchema,
    metric_name: z.string().min(1).max(128),
    metric_value: z.number(),
    threshold_value: z.number(),
    conclusion: GateConclusionSchema,
    passed: z.boolean(),
    evidence_mode: EvidenceModeSchema,
    detail: z.string().max(500),
    failed_fixture_ids: z.array(z.string().min(1).max(128)),
    evaluated_at_epoch_ms: z.number().int().min(0),
    retention_expires_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type TestbenchGateResultRecord = z.infer<typeof TestbenchGateResultRecordSchema>;

export const AttestationSubjectKindSchema = z.enum(["config", "server", "ios_build"]);
export type AttestationSubjectKind = z.infer<typeof AttestationSubjectKindSchema>;

export const AttestationWaiverItemSchema = z
  .object({
    waiver_id: z.string().min(1).max(128),
    gate_id: WaivableGateIdSchema,
    expires_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type AttestationWaiverItem = z.infer<typeof AttestationWaiverItemSchema>;

export const GateAttestationV1PayloadSchema = z
  .object({
    v: z.literal(1),
    subject: z
      .object({
        kind: AttestationSubjectKindSchema,
        version: z.string().min(1).max(64),
        commit: z.string().regex(/^[0-9a-f]{7,40}$/i),
        build_number: z.string().min(1).max(64).optional(),
      })
      .strict(),
    region_code: RegionCodeSchema,
    suite_name: TestbenchSuiteNameSchema,
    evidence_mode: EvidenceModeSchema,
    result: z.enum(["pass", "fail", "incomplete"]),
    gates: z.partialRecord(TestbenchGateIdSchema, GateConclusionSchema),
    waivers: z.array(AttestationWaiverItemSchema),
    report_sha256: Sha256HexSchema,
    must_fail_caught_count: z.number().int().min(0),
    must_fail_total_count: z.number().int().min(1),
    issued_at_epoch_ms: z.number().int().min(0),
    expires_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type GateAttestationV1Payload = z.infer<typeof GateAttestationV1PayloadSchema>;

export const SignedGateAttestationV1RecordSchema = z
  .object({
    attestation_id: z.string().min(1).max(128),
    jws_compact: z.string().regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
    payload: GateAttestationV1PayloadSchema,
    retention_expires_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type SignedGateAttestationV1Record = z.infer<typeof SignedGateAttestationV1RecordSchema>;

export const GateStatusQuerySchema = z
  .object({
    commit: z
      .string()
      .regex(/^[0-9a-f]{7,40}$/i)
      .optional(),
    build: z.string().min(1).max(64).optional(),
    config: z.string().min(1).max(64).optional(),
    region_code: RegionCodeSchema.optional(),
  })
  .strict();
export type GateStatusQuery = z.infer<typeof GateStatusQuerySchema>;

export const GateStatusResponseSchema = z
  .object({
    overall_conclusion: z.enum(["pass", "fail", "incomplete"]),
    release_allowed: z.boolean(),
    enabled_regions: z.array(RegionCodeSchema),
    attestations_by_region: z.partialRecord(
      RegionCodeSchema,
      SignedGateAttestationV1RecordSchema.nullable(),
    ),
    blocked_reasons: z.array(z.string()),
    checked_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type GateStatusResponse = z.infer<typeof GateStatusResponseSchema>;

export const ClientResultSourceSchema = z.enum(["xcode_cloud", "local_xcuitest"]);
export type ClientResultSource = z.infer<typeof ClientResultSourceSchema>;

export const ClientGateTagResultSchema = z
  .object({
    gate_id: TestbenchGateIdSchema,
    test_case_name: z.string().min(1).max(200),
    passed: z.boolean(),
    metric_value: z.number(),
    threshold_value: z.number(),
    duration_ms: z.number().int().min(0),
    detail: z.string().max(500),
  })
  .strict();
export type ClientGateTagResult = z.infer<typeof ClientGateTagResultSchema>;

export const ClientResultsImportRequestSchema = z
  .object({
    source: ClientResultSourceSchema,
    region_code: RegionCodeSchema,
    app_build_number: z.string().min(1).max(64),
    client_bundle_version: z.string().min(1).max(64),
    git_sha: z.string().regex(/^[0-9a-f]{7,40}$/i),
    executed_at_epoch_ms: z.number().int().min(0),
    junit_xml: z.string().max(1_000_000).optional(),
    gate_results: z.array(ClientGateTagResultSchema).min(1),
  })
  .strict();
export type ClientResultsImportRequest = z.infer<typeof ClientResultsImportRequestSchema>;

export const ClientResultsRecordSchema = z
  .object({
    import_id: z.string().min(1).max(128),
    source: ClientResultSourceSchema,
    region_code: RegionCodeSchema,
    app_build_number: z.string().min(1).max(64),
    client_bundle_version: z.string().min(1).max(64),
    git_sha: z.string().regex(/^[0-9a-f]{7,40}$/i),
    executed_at_epoch_ms: z.number().int().min(0),
    freshness_ttl_hours: z.number().int().min(1).max(168),
    expires_at_epoch_ms: z.number().int().min(0),
    imported_at_epoch_ms: z.number().int().min(0),
    gate_results: z.array(ClientGateTagResultSchema).min(1),
  })
  .strict();
export type ClientResultsRecord = z.infer<typeof ClientResultsRecordSchema>;

export const FailureCategorySchema = z.enum([
  "product_defect",
  "fixture_issue",
  "vendor_outage",
  "gate_invalid",
]);
export type FailureCategory = z.infer<typeof FailureCategorySchema>;

export const FailureStatusSchema = z.enum(["open", "claimed", "triaged", "retesting", "closed"]);
export type FailureStatus = z.infer<typeof FailureStatusSchema>;

export const FailureRecordSchema = z
  .object({
    failure_id: z.string().min(1).max(128),
    gate_id: TestbenchGateIdSchema,
    suite_run_id: z.string().min(1).max(128),
    suite_name: TestbenchSuiteNameSchema,
    region_code: RegionCodeSchema,
    status: FailureStatusSchema,
    assignee_actor_id: z.string().min(1).max(128).nullable(),
    category: FailureCategorySchema.nullable(),
    fix_commit_sha: z
      .string()
      .regex(/^[0-9a-f]{7,40}$/i)
      .nullable(),
    retest_run_id: z.string().min(1).max(128).nullable(),
    consecutive_vendor_failures: z.number().int().min(0),
    suggest_runtime_flag_check: z.boolean(),
    created_at_epoch_ms: z.number().int().min(0),
    triage_due_epoch_ms: z.number().int().min(0),
    triaged_at_epoch_ms: z.number().int().min(0).nullable(),
    closed_at_epoch_ms: z.number().int().min(0).nullable(),
  })
  .strict();
export type FailureRecord = z.infer<typeof FailureRecordSchema>;

export const FailureClaimRequestSchema = z
  .object({
    actor_id: z.string().min(1).max(128),
  })
  .strict();
export type FailureClaimRequest = z.infer<typeof FailureClaimRequestSchema>;

export const FailureTriageRequestSchema = z
  .object({
    actor_id: z.string().min(1).max(128),
    category: FailureCategorySchema,
    note: z.string().min(2).max(500),
  })
  .strict();
export type FailureTriageRequest = z.infer<typeof FailureTriageRequestSchema>;

export const FailureCloseRequestSchema = z
  .object({
    actor_id: z.string().min(1).max(128),
    fix_commit_sha: z.string().regex(/^[0-9a-f]{7,40}$/i),
    retest_run_id: z.string().min(1).max(128),
    approver_id: z.string().min(1).max(128).optional(),
  })
  .strict();
export type FailureCloseRequest = z.infer<typeof FailureCloseRequestSchema>;

export const WaiverStatusSchema = z.enum([
  "pending",
  "approved",
  "rejected",
  "expired",
  "retest_passed",
  "retest_failed",
]);
export type WaiverStatus = z.infer<typeof WaiverStatusSchema>;

export const WaiverCreateRequestSchema = z
  .object({
    gate_id: WaivableGateIdSchema,
    subject_version: z.string().min(1).max(64),
    region_code: RegionCodeSchema,
    reason: z.string().min(4).max(500),
    impact_assessment: z.string().min(4).max(500),
    remediation_plan: z.string().min(4).max(500),
    ttl_hours: z.number().int().min(1).max(168),
    requested_by: z.string().min(1).max(128),
  })
  .strict();
export type WaiverCreateRequest = z.infer<typeof WaiverCreateRequestSchema>;

export const WaiverDecisionRequestSchema = z
  .object({
    decision: z.enum(["approve", "reject"]),
    approver_id: z.string().min(1).max(128),
    comment: z.string().min(2).max(500),
  })
  .strict();
export type WaiverDecisionRequest = z.infer<typeof WaiverDecisionRequestSchema>;

export const WaiverRecordSchema = z
  .object({
    waiver_id: z.string().min(1).max(128),
    gate_id: WaivableGateIdSchema,
    subject_version: z.string().min(1).max(64),
    region_code: RegionCodeSchema,
    status: WaiverStatusSchema,
    reason: z.string().min(4).max(500),
    impact_assessment: z.string().min(4).max(500),
    remediation_plan: z.string().min(4).max(500),
    requested_by: z.string().min(1).max(128),
    approved_by: z.string().min(1).max(128).nullable(),
    retest_run_id: z.string().min(1).max(128).nullable(),
    retest_passed: z.boolean().nullable(),
    created_at_epoch_ms: z.number().int().min(0),
    expires_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type WaiverRecord = z.infer<typeof WaiverRecordSchema>;

export const BaselineRecordSchema = z
  .object({
    baseline_id: z.string().min(1).max(128),
    region_code: RegionCodeSchema,
    git_sha: z.string().regex(/^[0-9a-f]{7,40}$/i),
    config_version: z.string().min(1).max(64),
    active: z.boolean(),
    ttfa_p95_ms: z.number().int().min(0),
    cost_per_min_micros: z.number().int().min(0),
    activated_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type BaselineRecord = z.infer<typeof BaselineRecordSchema>;

export const RegressionAlertSchema = z
  .object({
    alert_id: z.string().min(1).max(128),
    region_code: RegionCodeSchema,
    baseline_id: z.string().min(1).max(128),
    suite_run_id: z.string().min(1).max(128),
    metric_name: z.string().min(1).max(128),
    baseline_value: z.number(),
    current_value: z.number(),
    delta_ratio: z.number(),
    threshold_ratio: z.number(),
    triggered_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type RegressionAlert = z.infer<typeof RegressionAlertSchema>;

export const RecordingFreshnessStatusSchema = z.enum(["fresh", "expired", "adapter_changed"]);
export type RecordingFreshnessStatus = z.infer<typeof RecordingFreshnessStatusSchema>;

export const RecordingRecordSchema = z
  .object({
    recording_id: z.string().min(1).max(128),
    vendor_id: z.string().min(1).max(64),
    model_or_voice_version: z.string().min(1).max(128),
    adapter_version: z.string().min(1).max(64),
    fixture_id: z.string().min(1).max(128),
    region_code: RegionCodeSchema,
    freshness_status: RecordingFreshnessStatusSchema,
    max_age_hours: z.number().int().min(1),
    recorded_at_epoch_ms: z.number().int().min(0),
    expires_at_epoch_ms: z.number().int().min(0),
    diff_summary: z.string().max(500).nullable(),
  })
  .strict();
export type RecordingRecord = z.infer<typeof RecordingRecordSchema>;

export const ReviewTaskKindSchema = z.enum([
  "naturalness_g6",
  "translation_spot_g1",
  "key_info_qual",
]);
export type ReviewTaskKind = z.infer<typeof ReviewTaskKindSchema>;

export const ReviewTaskStatusSchema = z.enum([
  "open",
  "in_progress",
  "tiebreaker_required",
  "completed",
  "expired",
]);
export type ReviewTaskStatus = z.infer<typeof ReviewTaskStatusSchema>;

export const ReviewTaskCreateRequestSchema = z
  .object({
    kind: ReviewTaskKindSchema,
    region_code: RegionCodeSchema,
    fixture_ids: z.array(z.string().min(1).max(128)).min(1).max(200),
    required_reviewers_count: z.number().int().min(1).max(5).default(2),
    deadline_epoch_ms: z.number().int().min(0),
    created_by: z.string().min(1).max(128),
  })
  .strict();
export type ReviewTaskCreateRequest = z.infer<typeof ReviewTaskCreateRequestSchema>;

export const ReviewTaskRecordSchema = z
  .object({
    task_id: z.string().min(1).max(128),
    kind: ReviewTaskKindSchema,
    region_code: RegionCodeSchema,
    fixture_ids: z.array(z.string().min(1).max(128)).min(1),
    required_reviewers_count: z.number().int().min(1).max(5),
    assigned_reviewers: z.array(z.string().min(1).max(128)),
    blind_pair_seed: z.string().min(4).max(64),
    status: ReviewTaskStatusSchema,
    created_by: z.string().min(1).max(128),
    created_at_epoch_ms: z.number().int().min(0),
    deadline_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type ReviewTaskRecord = z.infer<typeof ReviewTaskRecordSchema>;

export const ReviewScoreSubmitRequestSchema = z
  .object({
    fixture_id: z.string().min(1).max(128),
    reviewer_id: z.string().min(1).max(128),
    blind_slot: z.enum(["A", "B", "SINGLE"]),
    score: z.number().int().min(1).max(5),
    rubric_version: z.string().min(1).max(32),
    note: z.string().max(500).optional(),
  })
  .strict();
export type ReviewScoreSubmitRequest = z.infer<typeof ReviewScoreSubmitRequestSchema>;

export const ReviewScoreRecordSchema = z
  .object({
    score_id: z.string().min(1).max(128),
    task_id: z.string().min(1).max(128),
    fixture_id: z.string().min(1).max(128),
    reviewer_id: z.string().min(1).max(128),
    blind_slot: z.enum(["A", "B", "SINGLE"]),
    score: z.number().int().min(1).max(5),
    rubric_version: z.string().min(1).max(32),
    submitted_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type ReviewScoreRecord = z.infer<typeof ReviewScoreRecordSchema>;

export const ThresholdStatusSchema = z.enum([
  "pending_calibration",
  "proposed",
  "active",
  "superseded",
]);
export type ThresholdStatus = z.infer<typeof ThresholdStatusSchema>;

export const ThresholdRecordSchema = z
  .object({
    threshold_id: z.string().min(1).max(128),
    gate_id: TestbenchGateIdSchema,
    region_code: RegionCodeSchema,
    metric_name: z.string().min(1).max(128),
    value: z.number(),
    unit_label: z.string().min(1).max(32),
    status: ThresholdStatusSchema,
    calibration_report_ref: z.string().min(1).max(256).nullable(),
    effective_at_epoch_ms: z.number().int().min(0),
    approved_by: z.string().min(1).max(128).nullable(),
    previous_value: z.number().nullable(),
  })
  .strict();
export type ThresholdRecord = z.infer<typeof ThresholdRecordSchema>;

export const ThresholdApproveRequestSchema = z
  .object({
    proposed_value: z.number().finite(),
    calibration_report_ref: z.string().min(1).max(256),
    approver_id: z.string().min(1).max(128),
  })
  .strict();
export type ThresholdApproveRequest = z.infer<typeof ThresholdApproveRequestSchema>;

export const ReconciliationSubmitRequestSchema = z
  .object({
    region_code: RegionCodeSchema,
    period_month: z.string().regex(/^\d{4}-\d{2}$/),
    actual_vendor_bill_micros: z.number().int().min(0),
    prod_ttfa_p95_ms: z.number().int().min(0),
    actor_id: z.string().min(1).max(128),
  })
  .strict();
export type ReconciliationSubmitRequest = z.infer<typeof ReconciliationSubmitRequestSchema>;

export const ReconciliationReportSchema = z
  .object({
    recon_id: z.string().min(1).max(128),
    region_code: RegionCodeSchema,
    period_month: z.string().regex(/^\d{4}-\d{2}$/),
    modeled_cost_micros: z.number().int().min(0),
    actual_vendor_bill_micros: z.number().int().min(0),
    cost_delta_ratio: z.number(),
    testbench_ttfa_p95_ms: z.number().int().min(0),
    prod_ttfa_p95_ms: z.number().int().min(0),
    latency_delta_ratio: z.number(),
    drift_alert_triggered: z.boolean(),
    recompute_suggested: z.boolean(),
    created_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type ReconciliationReport = z.infer<typeof ReconciliationReportSchema>;

export const CostModelCategorySchema = z.enum([
  "text_gen",
  "translate",
  "tts_standard",
  "tts_neural",
]);
export type CostModelCategory = z.infer<typeof CostModelCategorySchema>;

export const BudgetLedgerEntrySchema = z
  .object({
    ledger_id: z.string().min(1).max(128),
    region_code: RegionCodeSchema,
    suite_run_id: z.string().min(1).max(128).nullable(),
    run_id: z.string().min(1).max(128),
    vendor_id: z.string().min(1).max(64),
    model_category: CostModelCategorySchema,
    cost_micros: z.number().int().min(0),
    debit_mc: z.number().int().min(0),
    currency: CurrencyCodeSchema,
    recorded_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type BudgetLedgerEntry = z.infer<typeof BudgetLedgerEntrySchema>;

export const BudgetOverrideStatusSchema = z.enum(["active", "expired", "revoked"]);
export type BudgetOverrideStatus = z.infer<typeof BudgetOverrideStatusSchema>;

export const BudgetOverrideRequestSchema = z
  .object({
    region_code: RegionCodeSchema,
    run_max_micros: z.number().int().min(1),
    suite_max_micros: z.number().int().min(1),
    day_max_micros: z.number().int().min(1),
    currency: CurrencyCodeSchema,
    ttl_hours: z.number().int().min(1).max(168),
    reason: z.string().min(4).max(500),
    requested_by: z.string().min(1).max(128),
    approved_by: z.string().min(1).max(128),
  })
  .strict();
export type BudgetOverrideRequest = z.infer<typeof BudgetOverrideRequestSchema>;

export const BudgetOverrideRecordSchema = z
  .object({
    override_id: z.string().min(1).max(128),
    region_code: RegionCodeSchema,
    run_max_micros: z.number().int().min(1),
    suite_max_micros: z.number().int().min(1),
    day_max_micros: z.number().int().min(1),
    currency: CurrencyCodeSchema,
    status: BudgetOverrideStatusSchema,
    reason: z.string().min(4).max(500),
    requested_by: z.string().min(1).max(128),
    approved_by: z.string().min(1).max(128),
    created_at_epoch_ms: z.number().int().min(0),
    expires_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type BudgetOverrideRecord = z.infer<typeof BudgetOverrideRecordSchema>;

export const CostBreakdownBucketSchema = z
  .object({
    model_category: CostModelCategorySchema,
    tier_code: TierCodeSchema,
    cost_micros: z.number().int().min(0),
    debit_mc: z.number().int().min(0),
    audio_duration_sec: z.number().int().min(0),
    post_count: z.number().int().min(0),
  })
  .strict();
export type CostBreakdownBucket = z.infer<typeof CostBreakdownBucketSchema>;

export const CostBreakdownReportSchema = z
  .object({
    region_code: RegionCodeSchema,
    pricing_config_version: z.string().min(1).max(64),
    currency: CurrencyCodeSchema,
    total_cost_micros: z.number().int().min(0),
    cost_per_audio_min_micros: z.number().int().min(0),
    cost_per_post_micros: z.number().int().min(0),
    avg_debit_mc_per_post: z.number().int().min(0),
    cost_to_debit_ratio: z.number().min(0),
    buckets: z.array(CostBreakdownBucketSchema),
  })
  .strict();
export type CostBreakdownReport = z.infer<typeof CostBreakdownReportSchema>;

export const SamplePackStatusSchema = z.enum(["pending_checks", "ready", "rejected"]);
export type SamplePackStatus = z.infer<typeof SamplePackStatusSchema>;

export const SamplePackGenerateRequestSchema = z
  .object({
    fixture_id: z.string().min(1).max(128),
    region_code: RegionCodeSchema,
    target_lang: TargetLanguageCodeSchema,
    git_sha: z.string().regex(/^[0-9a-f]{7,40}$/i),
    config_version: z.string().min(1).max(64),
    actor_id: z.string().min(1).max(128),
  })
  .strict();
export type SamplePackGenerateRequest = z.infer<typeof SamplePackGenerateRequestSchema>;

export const SamplePackRecordSchema = z
  .object({
    pack_id: z.string().min(1).max(128),
    fixture_id: z.string().min(1).max(128),
    region_code: RegionCodeSchema,
    target_lang: TargetLanguageCodeSchema,
    status: SamplePackStatusSchema,
    moderation_passed: z.boolean(),
    g10_label_passed: z.boolean(),
    g11_loudness_passed: z.boolean(),
    integrated_lufs: z.number().finite(),
    true_peak_dbtp: z.number().finite(),
    signature_jws: z.string().nullable(),
    pack_sha256: Sha256HexSchema,
    size_bytes: z.number().int().min(0),
    git_sha: z.string().regex(/^[0-9a-f]{7,40}$/i),
    config_version: z.string().min(1).max(64),
    created_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type SamplePackRecord = z.infer<typeof SamplePackRecordSchema>;

export const QualEfficiencyRecordSchema = z
  .object({
    eval_id: z.string().min(1).max(128),
    fixture_id: z.string().min(1).max(128),
    region_code: RegionCodeSchema,
    key_points_total: z.number().int().min(1),
    key_points_covered: z.number().int().min(0),
    program_duration_sec: z.number().int().min(1),
    baseline_linear_duration_sec: z.number().int().min(1),
    info_gain_ratio: z.number().min(0),
    non_gating: z.literal(true),
    evaluated_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type QualEfficiencyRecord = z.infer<typeof QualEfficiencyRecordSchema>;

export const TestbenchAuditActionSchema = z.enum([
  "live_vendor_run",
  "waiver_request",
  "waiver_decision",
  "budget_override",
  "review_task_create",
  "review_score_submit",
  "failure_claim",
  "failure_triage",
  "failure_close",
  "threshold_approve",
  "sample_pack_sign",
  "client_results_import",
  "reconciliation_import",
]);
export type TestbenchAuditAction = z.infer<typeof TestbenchAuditActionSchema>;

export const TestbenchAuditEntrySchema = z
  .object({
    audit_id: z.string().min(1).max(128),
    actor_id: z.string().min(1).max(128),
    actor_role: TestbenchRoleSchema,
    action: TestbenchAuditActionSchema,
    region_code: RegionCodeSchema,
    target_id: z.string().min(1).max(128),
    reason: z.string().min(1).max(500),
    detail_redacted: z.record(z.string(), z.unknown()),
    retention_hours: z.number().int().min(1),
    created_at_epoch_ms: z.number().int().min(0),
    retention_expires_at_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type TestbenchAuditEntry = z.infer<typeof TestbenchAuditEntrySchema>;
