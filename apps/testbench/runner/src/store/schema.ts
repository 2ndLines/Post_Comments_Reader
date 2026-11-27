import type { ClientGateTagResult, GateAttestationV1Payload } from "@pcr/contracts";
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";

export const testbenchPgSchema = pgSchema("testbench");

export const tbRuns = testbenchPgSchema.table(
  "runs",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    runId: text("run_id").primaryKey(),
    runKind: text("run_kind").notNull(),
    envMode: text("env_mode").notNull(),
    regionCode: text("region_code").notNull(),
    evidenceMode: text("evidence_mode").notNull(),
    suiteRunId: text("suite_run_id"),
    fixtureId: text("fixture_id"),
    stopAtStep: text("stop_at_step"),
    gitSha: text("git_sha").notNull(),
    configVersion: text("config_version").notNull(),
    status: text("status").notNull(),
    ephemeralTaskId: text("ephemeral_task_id").notNull(),
    startedAtEpochMs: bigint("started_at_epoch_ms", { mode: "number" }).notNull(),
    finishedAtEpochMs: bigint("finished_at_epoch_ms", { mode: "number" }),
    durationMs: integer("duration_ms").notNull(),
    costMicros: bigint("cost_micros", { mode: "number" }).notNull(),
    retentionExpiresAtEpochMs: bigint("retention_expires_at_epoch_ms", {
      mode: "number",
    }).notNull(),
  },
  (table) => [
    check("chk_tb_runs_region", sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`),
    check("chk_tb_runs_duration_ms", sql`${table.durationMs} >= 0`),
    check("chk_tb_runs_cost_micros", sql`${table.costMicros} >= 0`),
    index("idx_tb_runs_region_seq").on(table.regionCode, table.rowSeq.desc()),
    index("idx_tb_runs_retention").on(table.retentionExpiresAtEpochMs.asc()),
  ],
);

export const tbRunSteps = testbenchPgSchema.table(
  "run_steps",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    stepId: text("step_id").primaryKey(),
    runId: text("run_id").notNull(),
    stepName: text("step_name").notNull(),
    seq: integer("seq").notNull(),
    status: text("status").notNull(),
    providerId: text("provider_id"),
    modelId: text("model_id"),
    durationMs: integer("duration_ms").notNull(),
    costMicros: bigint("cost_micros", { mode: "number" }).notNull(),
    inputSummary: jsonb("input_summary").$type<Record<string, unknown>>().notNull(),
    outputSummary: jsonb("output_summary").$type<Record<string, unknown>>().notNull(),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
  },
  (table) => [
    check("chk_tb_run_steps_seq", sql`${table.seq} >= 0`),
    check("chk_tb_run_steps_duration_ms", sql`${table.durationMs} >= 0`),
    check("chk_tb_run_steps_cost_micros", sql`${table.costMicros} >= 0`),
    index("idx_tb_run_steps_run_seq").on(table.runId, table.rowSeq.asc()),
    index("idx_tb_run_steps_run_name").on(table.runId, table.stepName),
  ],
);

export const tbRunArtifacts = testbenchPgSchema.table(
  "run_artifacts",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    artifactId: text("artifact_id").primaryKey(),
    runId: text("run_id").notNull(),
    artifactKey: text("artifact_key").notNull(),
    kind: text("kind").notNull(),
    objectKey: text("object_key").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    sha256: text("sha256").notNull(),
    signedUrlTtlSec: integer("signed_url_ttl_sec").notNull(),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull(),
    createdAtEpochMs: bigint("created_at_epoch_ms", { mode: "number" }).notNull(),
    expiresAtEpochMs: bigint("expires_at_epoch_ms", { mode: "number" }).notNull(),
  },
  (table) => [
    check("chk_tb_run_artifacts_size_bytes", sql`${table.sizeBytes} >= 0`),
    check(
      "chk_tb_run_artifacts_ttl_sec",
      sql`${table.signedUrlTtlSec} >= 1 AND ${table.signedUrlTtlSec} <= 3600`,
    ),
    uniqueIndex("uq_tb_run_artifacts_run_key").on(table.runId, table.artifactKey),
    index("idx_tb_run_artifacts_expires").on(table.expiresAtEpochMs.asc()),
  ],
);

export const tbSuiteRuns = testbenchPgSchema.table(
  "suite_runs",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    suiteRunId: text("suite_run_id").primaryKey(),
    suiteName: text("suite_name").notNull(),
    regionCode: text("region_code").notNull(),
    envMode: text("env_mode").notNull(),
    evidenceMode: text("evidence_mode").notNull(),
    gitSha: text("git_sha").notNull(),
    configVersion: text("config_version").notNull(),
    status: text("status").notNull(),
    passedCount: integer("passed_count").notNull(),
    failedCount: integer("failed_count").notNull(),
    incompleteCount: integer("incomplete_count").notNull(),
    costMicros: bigint("cost_micros", { mode: "number" }).notNull(),
    durationMs: integer("duration_ms").notNull(),
    reportSha256: text("report_sha256").notNull(),
    startedAtEpochMs: bigint("started_at_epoch_ms", { mode: "number" }).notNull(),
    finishedAtEpochMs: bigint("finished_at_epoch_ms", { mode: "number" }),
    retentionExpiresAtEpochMs: bigint("retention_expires_at_epoch_ms", {
      mode: "number",
    }).notNull(),
  },
  (table) => [
    check("chk_tb_suite_runs_region", sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`),
    check("chk_tb_suite_runs_duration_ms", sql`${table.durationMs} >= 0`),
    check("chk_tb_suite_runs_cost_micros", sql`${table.costMicros} >= 0`),
    index("idx_tb_suite_runs_region_seq").on(table.regionCode, table.rowSeq.desc()),
    index("idx_tb_suite_runs_retention").on(table.retentionExpiresAtEpochMs.asc()),
  ],
);

export const tbGateResults = testbenchPgSchema.table(
  "gate_results",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    gateResultId: text("gate_result_id").primaryKey(),
    suiteRunId: text("suite_run_id").notNull(),
    gateId: text("gate_id").notNull(),
    regionCode: text("region_code").notNull(),
    metricName: text("metric_name").notNull(),
    metricValue: doublePrecision("metric_value").notNull(),
    thresholdValue: doublePrecision("threshold_value").notNull(),
    conclusion: text("conclusion").notNull(),
    passed: boolean("passed").notNull(),
    evidenceMode: text("evidence_mode").notNull(),
    detail: text("detail").notNull(),
    failedFixtureIds: jsonb("failed_fixture_ids").$type<string[]>().notNull(),
    evaluatedAtEpochMs: bigint("evaluated_at_epoch_ms", { mode: "number" }).notNull(),
    retentionExpiresAtEpochMs: bigint("retention_expires_at_epoch_ms", {
      mode: "number",
    }).notNull(),
  },
  (table) => [
    check("chk_tb_gate_results_region", sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`),
    index("idx_tb_gate_results_suite").on(table.suiteRunId, table.rowSeq.asc()),
    index("idx_tb_gate_results_region").on(table.regionCode, table.rowSeq.asc()),
    index("idx_tb_gate_results_retention").on(table.retentionExpiresAtEpochMs.asc()),
  ],
);

export const tbVendorCalls = testbenchPgSchema.table(
  "vendor_calls",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    callId: text("call_id").primaryKey(),
    runId: text("run_id").notNull(),
    vendorId: text("vendor_id").notNull(),
    modelId: text("model_id").notNull(),
    taskKind: text("task_kind").notNull(),
    durationMs: integer("duration_ms").notNull(),
    costMicros: bigint("cost_micros", { mode: "number" }).notNull(),
    recordedAtEpochMs: bigint("recorded_at_epoch_ms", { mode: "number" }).notNull(),
  },
  (table) => [
    check("chk_tb_vendor_calls_duration_ms", sql`${table.durationMs} >= 0`),
    check("chk_tb_vendor_calls_cost_micros", sql`${table.costMicros} >= 0`),
    index("idx_tb_vendor_calls_run").on(table.runId, table.rowSeq.asc()),
    index("idx_tb_vendor_calls_recorded").on(table.recordedAtEpochMs.asc()),
  ],
);

export const tbFailures = testbenchPgSchema.table(
  "failures",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    failureId: text("failure_id").primaryKey(),
    gateId: text("gate_id").notNull(),
    suiteRunId: text("suite_run_id").notNull(),
    suiteName: text("suite_name").notNull(),
    regionCode: text("region_code").notNull(),
    status: text("status").notNull(),
    assigneeActorId: text("assignee_actor_id"),
    category: text("category"),
    fixCommitSha: text("fix_commit_sha"),
    retestRunId: text("retest_run_id"),
    consecutiveVendorFailures: integer("consecutive_vendor_failures").notNull(),
    suggestRuntimeFlagCheck: boolean("suggest_runtime_flag_check").notNull(),
    createdAtEpochMs: bigint("created_at_epoch_ms", { mode: "number" }).notNull(),
    triageDueEpochMs: bigint("triage_due_epoch_ms", { mode: "number" }).notNull(),
    triagedAtEpochMs: bigint("triaged_at_epoch_ms", { mode: "number" }),
    closedAtEpochMs: bigint("closed_at_epoch_ms", { mode: "number" }),
  },
  (table) => [
    check("chk_tb_failures_region", sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`),
    index("idx_tb_failures_region_gate").on(table.regionCode, table.gateId, table.rowSeq.asc()),
  ],
);

export const tbWaivers = testbenchPgSchema.table(
  "waivers",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    waiverId: text("waiver_id").primaryKey(),
    gateId: text("gate_id").notNull(),
    subjectVersion: text("subject_version").notNull(),
    regionCode: text("region_code").notNull(),
    status: text("status").notNull(),
    reason: text("reason").notNull(),
    impactAssessment: text("impact_assessment").notNull(),
    remediationPlan: text("remediation_plan").notNull(),
    requestedBy: text("requested_by").notNull(),
    approvedBy: text("approved_by"),
    retestRunId: text("retest_run_id"),
    retestPassed: boolean("retest_passed"),
    createdAtEpochMs: bigint("created_at_epoch_ms", { mode: "number" }).notNull(),
    expiresAtEpochMs: bigint("expires_at_epoch_ms", { mode: "number" }).notNull(),
  },
  (table) => [
    check("chk_tb_waivers_region", sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`),
    index("idx_tb_waivers_region").on(table.regionCode, table.rowSeq.asc()),
  ],
);

export const tbBaselines = testbenchPgSchema.table(
  "baselines",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    baselineId: text("baseline_id").primaryKey(),
    regionCode: text("region_code").notNull(),
    gitSha: text("git_sha").notNull(),
    configVersion: text("config_version").notNull(),
    active: boolean("active").notNull(),
    ttfaP95Ms: integer("ttfa_p95_ms").notNull(),
    costPerMinMicros: bigint("cost_per_min_micros", { mode: "number" }).notNull(),
    activatedAtEpochMs: bigint("activated_at_epoch_ms", { mode: "number" }).notNull(),
  },
  (table) => [
    check("chk_tb_baselines_region", sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`),
    check("chk_tb_baselines_ttfa_p95_ms", sql`${table.ttfaP95Ms} >= 0`),
    check("chk_tb_baselines_cost_micros", sql`${table.costPerMinMicros} >= 0`),
    index("idx_tb_baselines_region_active").on(table.regionCode, table.active),
  ],
);

export const tbRecordings = testbenchPgSchema.table(
  "recordings",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    recordingId: text("recording_id").primaryKey(),
    vendorId: text("vendor_id").notNull(),
    modelOrVoiceVersion: text("model_or_voice_version").notNull(),
    adapterVersion: text("adapter_version").notNull(),
    fixtureId: text("fixture_id").notNull(),
    regionCode: text("region_code").notNull(),
    freshnessStatus: text("freshness_status").notNull(),
    maxAgeHours: integer("max_age_hours").notNull(),
    recordedAtEpochMs: bigint("recorded_at_epoch_ms", { mode: "number" }).notNull(),
    expiresAtEpochMs: bigint("expires_at_epoch_ms", { mode: "number" }).notNull(),
    diffSummary: text("diff_summary"),
  },
  (table) => [
    check("chk_tb_recordings_region", sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`),
    index("idx_tb_recordings_region").on(table.regionCode, table.rowSeq.asc()),
    index("idx_tb_recordings_expires").on(table.expiresAtEpochMs.asc()),
  ],
);

export const tbReviewTasks = testbenchPgSchema.table(
  "review_tasks",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    taskId: text("task_id").primaryKey(),
    kind: text("kind").notNull(),
    regionCode: text("region_code").notNull(),
    fixtureIds: jsonb("fixture_ids").$type<string[]>().notNull(),
    requiredReviewersCount: integer("required_reviewers_count").notNull(),
    assignedReviewers: jsonb("assigned_reviewers").$type<string[]>().notNull(),
    blindPairSeed: text("blind_pair_seed").notNull(),
    status: text("status").notNull(),
    createdBy: text("created_by").notNull(),
    createdAtEpochMs: bigint("created_at_epoch_ms", { mode: "number" }).notNull(),
    deadlineEpochMs: bigint("deadline_epoch_ms", { mode: "number" }).notNull(),
  },
  (table) => [
    check("chk_tb_review_tasks_region", sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`),
    index("idx_tb_review_tasks_region").on(table.regionCode, table.rowSeq.asc()),
  ],
);

export const tbReviewScores = testbenchPgSchema.table(
  "review_scores",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    scoreId: text("score_id").primaryKey(),
    taskId: text("task_id").notNull(),
    fixtureId: text("fixture_id").notNull(),
    reviewerId: text("reviewer_id").notNull(),
    blindSlot: text("blind_slot").notNull(),
    score: integer("score").notNull(),
    rubricVersion: text("rubric_version").notNull(),
    submittedAtEpochMs: bigint("submitted_at_epoch_ms", { mode: "number" }).notNull(),
  },
  (table) => [
    check("chk_tb_review_scores_score", sql`${table.score} >= 1 AND ${table.score} <= 5`),
    index("idx_tb_review_scores_task").on(table.taskId, table.rowSeq.asc()),
  ],
);

export const tbThresholds = testbenchPgSchema.table(
  "thresholds",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    thresholdId: text("threshold_id").primaryKey(),
    gateId: text("gate_id").notNull(),
    regionCode: text("region_code").notNull(),
    metricName: text("metric_name").notNull(),
    value: doublePrecision("value").notNull(),
    unitLabel: text("unit_label").notNull(),
    status: text("status").notNull(),
    calibrationReportRef: text("calibration_report_ref"),
    effectiveAtEpochMs: bigint("effective_at_epoch_ms", { mode: "number" }).notNull(),
    approvedBy: text("approved_by"),
    previousValue: doublePrecision("previous_value"),
  },
  (table) => [
    check("chk_tb_thresholds_region", sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`),
    index("idx_tb_thresholds_region").on(table.regionCode, table.rowSeq.asc()),
  ],
);

export const tbAudit = testbenchPgSchema.table(
  "tb_audit",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    auditId: text("audit_id").primaryKey(),
    actorId: text("actor_id").notNull(),
    actorRole: text("actor_role").notNull(),
    action: text("action").notNull(),
    regionCode: text("region_code").notNull(),
    targetId: text("target_id").notNull(),
    reason: text("reason").notNull(),
    detailRedacted: jsonb("detail_redacted").$type<Record<string, unknown>>().notNull(),
    retentionHours: integer("retention_hours").notNull(),
    createdAtEpochMs: bigint("created_at_epoch_ms", { mode: "number" }).notNull(),
    retentionExpiresAtEpochMs: bigint("retention_expires_at_epoch_ms", {
      mode: "number",
    }).notNull(),
  },
  (table) => [
    check("chk_tb_audit_region", sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`),
    index("idx_tb_audit_region_seq").on(table.regionCode, table.rowSeq.desc()),
    index("idx_tb_audit_retention").on(table.retentionExpiresAtEpochMs.asc()),
  ],
);

export const tbClientResults = testbenchPgSchema.table(
  "client_results",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    importId: text("import_id").primaryKey(),
    source: text("source").notNull(),
    regionCode: text("region_code").notNull(),
    appBuildNumber: text("app_build_number").notNull(),
    clientBundleVersion: text("client_bundle_version").notNull(),
    gitSha: text("git_sha").notNull(),
    executedAtEpochMs: bigint("executed_at_epoch_ms", { mode: "number" }).notNull(),
    freshnessTtlHours: integer("freshness_ttl_hours").notNull(),
    expiresAtEpochMs: bigint("expires_at_epoch_ms", { mode: "number" }).notNull(),
    importedAtEpochMs: bigint("imported_at_epoch_ms", { mode: "number" }).notNull(),
    gateResults: jsonb("gate_results").$type<ClientGateTagResult[]>().notNull(),
  },
  (table) => [
    check(
      "chk_tb_client_results_region",
      sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`,
    ),
    index("idx_tb_client_results_region_seq").on(table.regionCode, table.rowSeq.desc()),
    index("idx_tb_client_results_expires").on(table.expiresAtEpochMs.asc()),
  ],
);

export const tbAttestations = testbenchPgSchema.table(
  "attestations",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    attestationId: text("attestation_id").primaryKey(),
    jwsCompact: text("jws_compact").notNull(),
    regionCode: text("region_code").notNull(),
    subjectCommit: text("subject_commit").notNull(),
    subjectBuildNumber: text("subject_build_number"),
    subjectVersion: text("subject_version").notNull(),
    payload: jsonb("payload").$type<GateAttestationV1Payload>().notNull(),
    retentionExpiresAtEpochMs: bigint("retention_expires_at_epoch_ms", {
      mode: "number",
    }).notNull(),
  },
  (table) => [
    check("chk_tb_attestations_region", sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`),
    index("idx_tb_attestations_query").on(
      table.regionCode,
      table.subjectCommit,
      table.subjectVersion,
    ),
    index("idx_tb_attestations_retention").on(table.retentionExpiresAtEpochMs.asc()),
  ],
);

export const tbBudgetLedger = testbenchPgSchema.table(
  "budget_ledger",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    ledgerId: text("ledger_id").primaryKey(),
    regionCode: text("region_code").notNull(),
    suiteRunId: text("suite_run_id"),
    runId: text("run_id").notNull(),
    vendorId: text("vendor_id").notNull(),
    modelCategory: text("model_category").notNull(),
    costMicros: bigint("cost_micros", { mode: "number" }).notNull(),
    debitMc: bigint("debit_mc", { mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    recordedAtEpochMs: bigint("recorded_at_epoch_ms", { mode: "number" }).notNull(),
  },
  (table) => [
    check(
      "chk_tb_budget_ledger_region",
      sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`,
    ),
    check("chk_tb_budget_ledger_cost_micros", sql`${table.costMicros} >= 0`),
    check("chk_tb_budget_ledger_debit_mc", sql`${table.debitMc} >= 0`),
    index("idx_tb_budget_ledger_region").on(table.regionCode, table.rowSeq.asc()),
    index("idx_tb_budget_ledger_recorded").on(table.recordedAtEpochMs.asc()),
  ],
);

export const tbBudgetOverrides = testbenchPgSchema.table(
  "budget_overrides",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    overrideId: text("override_id").primaryKey(),
    regionCode: text("region_code").notNull(),
    runMaxMicros: bigint("run_max_micros", { mode: "number" }).notNull(),
    suiteMaxMicros: bigint("suite_max_micros", { mode: "number" }).notNull(),
    dayMaxMicros: bigint("day_max_micros", { mode: "number" }).notNull(),
    currency: text("currency").notNull(),
    status: text("status").notNull(),
    reason: text("reason").notNull(),
    requestedBy: text("requested_by").notNull(),
    approvedBy: text("approved_by").notNull(),
    createdAtEpochMs: bigint("created_at_epoch_ms", { mode: "number" }).notNull(),
    expiresAtEpochMs: bigint("expires_at_epoch_ms", { mode: "number" }).notNull(),
  },
  (table) => [
    check(
      "chk_tb_budget_overrides_region",
      sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`,
    ),
    check("chk_tb_budget_overrides_run_max_micros", sql`${table.runMaxMicros} >= 1`),
    check("chk_tb_budget_overrides_suite_max_micros", sql`${table.suiteMaxMicros} >= 1`),
    check("chk_tb_budget_overrides_day_max_micros", sql`${table.dayMaxMicros} >= 1`),
    index("idx_tb_budget_overrides_region").on(table.regionCode, table.rowSeq.asc()),
  ],
);

export const tbSamplePacks = testbenchPgSchema.table(
  "sample_packs",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    packId: text("pack_id").primaryKey(),
    fixtureId: text("fixture_id").notNull(),
    regionCode: text("region_code").notNull(),
    targetLang: text("target_lang").notNull(),
    status: text("status").notNull(),
    moderationPassed: boolean("moderation_passed").notNull(),
    g10LabelPassed: boolean("g10_label_passed").notNull(),
    g11LoudnessPassed: boolean("g11_loudness_passed").notNull(),
    integratedLufs: doublePrecision("integrated_lufs").notNull(),
    truePeakDbtp: doublePrecision("true_peak_dbtp").notNull(),
    signatureJws: text("signature_jws"),
    packSha256: text("pack_sha256").notNull(),
    sizeBytes: bigint("size_bytes", { mode: "number" }).notNull(),
    gitSha: text("git_sha").notNull(),
    configVersion: text("config_version").notNull(),
    createdAtEpochMs: bigint("created_at_epoch_ms", { mode: "number" }).notNull(),
  },
  (table) => [
    check("chk_tb_sample_packs_region", sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`),
    check("chk_tb_sample_packs_size_bytes", sql`${table.sizeBytes} >= 0`),
    index("idx_tb_sample_packs_region").on(table.regionCode, table.rowSeq.asc()),
  ],
);

export const tbReconciliations = testbenchPgSchema.table(
  "reconciliations",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    reconId: text("recon_id").primaryKey(),
    regionCode: text("region_code").notNull(),
    periodMonth: text("period_month").notNull(),
    modeledCostMicros: bigint("modeled_cost_micros", { mode: "number" }).notNull(),
    actualVendorBillMicros: bigint("actual_vendor_bill_micros", { mode: "number" }).notNull(),
    costDeltaRatio: doublePrecision("cost_delta_ratio").notNull(),
    testbenchTtfaP95Ms: integer("testbench_ttfa_p95_ms").notNull(),
    prodTtfaP95Ms: integer("prod_ttfa_p95_ms").notNull(),
    latencyDeltaRatio: doublePrecision("latency_delta_ratio").notNull(),
    driftAlertTriggered: boolean("drift_alert_triggered").notNull(),
    recomputeSuggested: boolean("recompute_suggested").notNull(),
    createdAtEpochMs: bigint("created_at_epoch_ms", { mode: "number" }).notNull(),
  },
  (table) => [
    check(
      "chk_tb_reconciliations_region",
      sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`,
    ),
    index("idx_tb_reconciliations_region").on(table.regionCode, table.rowSeq.asc()),
  ],
);

export const tbQualEfficiency = testbenchPgSchema.table(
  "qual_efficiency",
  {
    rowSeq: bigserial("row_seq", { mode: "number" }).notNull(),
    evalId: text("eval_id").primaryKey(),
    fixtureId: text("fixture_id").notNull(),
    regionCode: text("region_code").notNull(),
    keyPointsTotal: integer("key_points_total").notNull(),
    keyPointsCovered: integer("key_points_covered").notNull(),
    programDurationSec: integer("program_duration_sec").notNull(),
    baselineLinearDurationSec: integer("baseline_linear_duration_sec").notNull(),
    infoGainRatio: doublePrecision("info_gain_ratio").notNull(),
    nonGating: boolean("non_gating").notNull(),
    evaluatedAtEpochMs: bigint("evaluated_at_epoch_ms", { mode: "number" }).notNull(),
  },
  (table) => [
    check(
      "chk_tb_qual_efficiency_region",
      sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`,
    ),
    index("idx_tb_qual_efficiency_region").on(table.regionCode, table.rowSeq.asc()),
  ],
);

export const testbenchSchema = {
  tbRuns,
  tbRunSteps,
  tbRunArtifacts,
  tbSuiteRuns,
  tbGateResults,
  tbVendorCalls,
  tbFailures,
  tbWaivers,
  tbBaselines,
  tbRecordings,
  tbReviewTasks,
  tbReviewScores,
  tbThresholds,
  tbAudit,
  tbClientResults,
  tbAttestations,
  tbBudgetLedger,
  tbBudgetOverrides,
  tbSamplePacks,
  tbReconciliations,
  tbQualEfficiency,
} as const;
