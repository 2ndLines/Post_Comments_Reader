import type {
  BaselineRecord,
  BudgetLedgerEntry,
  BudgetOverrideRecord,
  ClientResultsRecord,
  FailureRecord,
  QualEfficiencyRecord,
  ReconciliationReport,
  RecordingRecord,
  RegionCode,
  ReviewScoreRecord,
  ReviewTaskRecord,
  SamplePackRecord,
  SignedGateAttestationV1Record,
  TestbenchAuditEntry,
  TestbenchGateResultRecord,
  TestbenchRunArtifactRecord,
  TestbenchRunRecord,
  TestbenchRunStepRecord,
  TestbenchSuiteRunRecord,
  TestbenchVendorCallRecord,
  ThresholdRecord,
  WaiverRecord,
} from "@pcr/contracts";
import { and, asc, desc, eq, gt, inArray, lte, or } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";
import type { RetentionCleanupReport, TestbenchStorePorts } from "./ports.ts";
import {
  tbAttestations,
  tbAudit,
  tbBaselines,
  tbBudgetLedger,
  tbBudgetOverrides,
  tbClientResults,
  tbFailures,
  tbGateResults,
  tbQualEfficiency,
  tbReconciliations,
  tbRecordings,
  tbReviewScores,
  tbReviewTasks,
  tbRunArtifacts,
  tbRunSteps,
  tbRuns,
  tbSamplePacks,
  tbSuiteRuns,
  tbThresholds,
  tbVendorCalls,
  tbWaivers,
  testbenchSchema,
} from "./schema.ts";

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export type TestbenchPgDb = NodePgDatabase<typeof testbenchSchema>;

export interface PgTestbenchStoreOptions {
  readonly connectionString?: string;
  readonly pool?: Pool;
  readonly maxConnections?: number;
  readonly idleTimeoutMs?: number;
  readonly connectionTimeoutMs?: number;
  readonly nowMs?: () => number;
}

export interface PgTestbenchStore extends TestbenchStorePorts {
  readonly storeMode: "pg";
  close(): Promise<void>;
}

function assertValidEpochMs(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError(`Expected non-negative safe integer epoch ms (received ${String(value)})`);
  }
  return value;
}

function normalizeLimit(limit: number | undefined): number | null {
  if (limit === undefined || !Number.isSafeInteger(limit) || limit < 0) {
    return null;
  }
  return limit;
}

function pickPatchFields<TPatch extends object>(
  patch: TPatch,
  fieldMap: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const src = patch as Record<string, unknown>;
  for (const [snakeKey, camelKey] of Object.entries(fieldMap)) {
    const val = src[snakeKey];
    if (val !== undefined) {
      out[camelKey] = val;
    }
  }
  return out;
}

function mapRunRow(row: typeof tbRuns.$inferSelect): TestbenchRunRecord {
  return {
    run_id: row.runId,
    run_kind: row.runKind as TestbenchRunRecord["run_kind"],
    env_mode: row.envMode as TestbenchRunRecord["env_mode"],
    region_code: row.regionCode as RegionCode,
    evidence_mode: row.evidenceMode as TestbenchRunRecord["evidence_mode"],
    suite_run_id: row.suiteRunId,
    fixture_id: row.fixtureId,
    stop_at_step: row.stopAtStep as TestbenchRunRecord["stop_at_step"],
    git_sha: row.gitSha,
    config_version: row.configVersion,
    status: row.status as TestbenchRunRecord["status"],
    ephemeral_task_id: row.ephemeralTaskId,
    started_at_epoch_ms: row.startedAtEpochMs,
    finished_at_epoch_ms: row.finishedAtEpochMs,
    duration_ms: row.durationMs,
    cost_micros: row.costMicros,
    retention_expires_at_epoch_ms: row.retentionExpiresAtEpochMs,
  };
}

function mapRunStepRow(row: typeof tbRunSteps.$inferSelect): TestbenchRunStepRecord {
  return {
    step_id: row.stepId,
    run_id: row.runId,
    step_name: row.stepName as TestbenchRunStepRecord["step_name"],
    seq: row.seq,
    status: row.status as TestbenchRunStepRecord["status"],
    provider_id: row.providerId,
    model_id: row.modelId,
    duration_ms: row.durationMs,
    cost_micros: row.costMicros,
    input_summary: row.inputSummary,
    output_summary: row.outputSummary,
    error_code: row.errorCode,
    error_message: row.errorMessage,
  };
}

function mapRunArtifactRow(row: typeof tbRunArtifacts.$inferSelect): TestbenchRunArtifactRecord {
  return {
    artifact_id: row.artifactId,
    run_id: row.runId,
    artifact_key: row.artifactKey,
    kind: row.kind as TestbenchRunArtifactRecord["kind"],
    object_key: row.objectKey,
    size_bytes: row.sizeBytes,
    sha256: row.sha256,
    signed_url_ttl_sec: row.signedUrlTtlSec,
    meta: row.meta,
    created_at_epoch_ms: row.createdAtEpochMs,
    expires_at_epoch_ms: row.expiresAtEpochMs,
  };
}

function mapSuiteRunRow(row: typeof tbSuiteRuns.$inferSelect): TestbenchSuiteRunRecord {
  return {
    suite_run_id: row.suiteRunId,
    suite_name: row.suiteName as TestbenchSuiteRunRecord["suite_name"],
    region_code: row.regionCode as RegionCode,
    env_mode: row.envMode as TestbenchSuiteRunRecord["env_mode"],
    evidence_mode: row.evidenceMode as TestbenchSuiteRunRecord["evidence_mode"],
    git_sha: row.gitSha,
    config_version: row.configVersion,
    status: row.status as TestbenchSuiteRunRecord["status"],
    passed_count: row.passedCount,
    failed_count: row.failedCount,
    incomplete_count: row.incompleteCount,
    cost_micros: row.costMicros,
    duration_ms: row.durationMs,
    report_sha256: row.reportSha256,
    started_at_epoch_ms: row.startedAtEpochMs,
    finished_at_epoch_ms: row.finishedAtEpochMs,
    retention_expires_at_epoch_ms: row.retentionExpiresAtEpochMs,
  };
}

function mapGateResultRow(row: typeof tbGateResults.$inferSelect): TestbenchGateResultRecord {
  return {
    gate_result_id: row.gateResultId,
    suite_run_id: row.suiteRunId,
    gate_id: row.gateId as TestbenchGateResultRecord["gate_id"],
    region_code: row.regionCode as RegionCode,
    metric_name: row.metricName,
    metric_value: row.metricValue,
    threshold_value: row.thresholdValue,
    conclusion: row.conclusion as TestbenchGateResultRecord["conclusion"],
    passed: row.passed,
    evidence_mode: row.evidenceMode as TestbenchGateResultRecord["evidence_mode"],
    detail: row.detail,
    failed_fixture_ids: row.failedFixtureIds,
    evaluated_at_epoch_ms: row.evaluatedAtEpochMs,
    retention_expires_at_epoch_ms: row.retentionExpiresAtEpochMs,
  };
}

function mapVendorCallRow(row: typeof tbVendorCalls.$inferSelect): TestbenchVendorCallRecord {
  return {
    call_id: row.callId,
    run_id: row.runId,
    vendor_id: row.vendorId,
    model_id: row.modelId,
    task_kind: row.taskKind,
    duration_ms: row.durationMs,
    cost_micros: row.costMicros,
    recorded_at_epoch_ms: row.recordedAtEpochMs,
  };
}

function mapFailureRow(row: typeof tbFailures.$inferSelect): FailureRecord {
  return {
    failure_id: row.failureId,
    gate_id: row.gateId as FailureRecord["gate_id"],
    suite_run_id: row.suiteRunId,
    suite_name: row.suiteName as FailureRecord["suite_name"],
    region_code: row.regionCode as RegionCode,
    status: row.status as FailureRecord["status"],
    assignee_actor_id: row.assigneeActorId,
    category: row.category as FailureRecord["category"],
    fix_commit_sha: row.fixCommitSha,
    retest_run_id: row.retestRunId,
    consecutive_vendor_failures: row.consecutiveVendorFailures,
    suggest_runtime_flag_check: row.suggestRuntimeFlagCheck,
    created_at_epoch_ms: row.createdAtEpochMs,
    triage_due_epoch_ms: row.triageDueEpochMs,
    triaged_at_epoch_ms: row.triagedAtEpochMs,
    closed_at_epoch_ms: row.closedAtEpochMs,
  };
}

function mapWaiverRow(row: typeof tbWaivers.$inferSelect): WaiverRecord {
  return {
    waiver_id: row.waiverId,
    gate_id: row.gateId as WaiverRecord["gate_id"],
    subject_version: row.subjectVersion,
    region_code: row.regionCode as RegionCode,
    status: row.status as WaiverRecord["status"],
    reason: row.reason,
    impact_assessment: row.impactAssessment,
    remediation_plan: row.remediationPlan,
    requested_by: row.requestedBy,
    approved_by: row.approvedBy,
    retest_run_id: row.retestRunId,
    retest_passed: row.retestPassed,
    created_at_epoch_ms: row.createdAtEpochMs,
    expires_at_epoch_ms: row.expiresAtEpochMs,
  };
}

function mapBaselineRow(row: typeof tbBaselines.$inferSelect): BaselineRecord {
  return {
    baseline_id: row.baselineId,
    region_code: row.regionCode as RegionCode,
    git_sha: row.gitSha,
    config_version: row.configVersion,
    active: row.active,
    ttfa_p95_ms: row.ttfaP95Ms,
    cost_per_min_micros: row.costPerMinMicros,
    activated_at_epoch_ms: row.activatedAtEpochMs,
  };
}

function mapRecordingRow(row: typeof tbRecordings.$inferSelect): RecordingRecord {
  return {
    recording_id: row.recordingId,
    vendor_id: row.vendorId,
    model_or_voice_version: row.modelOrVoiceVersion,
    adapter_version: row.adapterVersion,
    fixture_id: row.fixtureId,
    region_code: row.regionCode as RegionCode,
    freshness_status: row.freshnessStatus as RecordingRecord["freshness_status"],
    max_age_hours: row.maxAgeHours,
    recorded_at_epoch_ms: row.recordedAtEpochMs,
    expires_at_epoch_ms: row.expiresAtEpochMs,
    diff_summary: row.diffSummary,
  };
}

function mapReviewTaskRow(row: typeof tbReviewTasks.$inferSelect): ReviewTaskRecord {
  return {
    task_id: row.taskId,
    kind: row.kind as ReviewTaskRecord["kind"],
    region_code: row.regionCode as RegionCode,
    fixture_ids: row.fixtureIds,
    required_reviewers_count: row.requiredReviewersCount,
    assigned_reviewers: row.assignedReviewers,
    blind_pair_seed: row.blindPairSeed,
    status: row.status as ReviewTaskRecord["status"],
    created_by: row.createdBy,
    created_at_epoch_ms: row.createdAtEpochMs,
    deadline_epoch_ms: row.deadlineEpochMs,
  };
}

function mapReviewScoreRow(row: typeof tbReviewScores.$inferSelect): ReviewScoreRecord {
  return {
    score_id: row.scoreId,
    task_id: row.taskId,
    fixture_id: row.fixtureId,
    reviewer_id: row.reviewerId,
    blind_slot: row.blindSlot as ReviewScoreRecord["blind_slot"],
    score: row.score,
    rubric_version: row.rubricVersion,
    submitted_at_epoch_ms: row.submittedAtEpochMs,
  };
}

function mapThresholdRow(row: typeof tbThresholds.$inferSelect): ThresholdRecord {
  return {
    threshold_id: row.thresholdId,
    gate_id: row.gateId as ThresholdRecord["gate_id"],
    region_code: row.regionCode as RegionCode,
    metric_name: row.metricName,
    value: row.value,
    unit_label: row.unitLabel,
    status: row.status as ThresholdRecord["status"],
    calibration_report_ref: row.calibrationReportRef,
    effective_at_epoch_ms: row.effectiveAtEpochMs,
    approved_by: row.approvedBy,
    previous_value: row.previousValue,
  };
}

function mapAuditRow(row: typeof tbAudit.$inferSelect): TestbenchAuditEntry {
  return {
    audit_id: row.auditId,
    actor_id: row.actorId,
    actor_role: row.actorRole as TestbenchAuditEntry["actor_role"],
    action: row.action as TestbenchAuditEntry["action"],
    region_code: row.regionCode as RegionCode,
    target_id: row.targetId,
    reason: row.reason,
    detail_redacted: row.detailRedacted,
    retention_hours: row.retentionHours,
    created_at_epoch_ms: row.createdAtEpochMs,
    retention_expires_at_epoch_ms: row.retentionExpiresAtEpochMs,
  };
}

function mapClientResultRow(row: typeof tbClientResults.$inferSelect): ClientResultsRecord {
  return {
    import_id: row.importId,
    source: row.source as ClientResultsRecord["source"],
    region_code: row.regionCode as RegionCode,
    app_build_number: row.appBuildNumber,
    client_bundle_version: row.clientBundleVersion,
    git_sha: row.gitSha,
    executed_at_epoch_ms: row.executedAtEpochMs,
    freshness_ttl_hours: row.freshnessTtlHours,
    expires_at_epoch_ms: row.expiresAtEpochMs,
    imported_at_epoch_ms: row.importedAtEpochMs,
    gate_results: row.gateResults,
  };
}

function mapAttestationRow(row: typeof tbAttestations.$inferSelect): SignedGateAttestationV1Record {
  return {
    attestation_id: row.attestationId,
    jws_compact: row.jwsCompact,
    payload: row.payload,
    retention_expires_at_epoch_ms: row.retentionExpiresAtEpochMs,
  };
}

function mapBudgetLedgerRow(row: typeof tbBudgetLedger.$inferSelect): BudgetLedgerEntry {
  return {
    ledger_id: row.ledgerId,
    region_code: row.regionCode as RegionCode,
    suite_run_id: row.suiteRunId,
    run_id: row.runId,
    vendor_id: row.vendorId,
    model_category: row.modelCategory as BudgetLedgerEntry["model_category"],
    cost_micros: row.costMicros,
    debit_mc: row.debitMc,
    currency: row.currency as BudgetLedgerEntry["currency"],
    recorded_at_epoch_ms: row.recordedAtEpochMs,
  };
}

function mapBudgetOverrideRow(row: typeof tbBudgetOverrides.$inferSelect): BudgetOverrideRecord {
  return {
    override_id: row.overrideId,
    region_code: row.regionCode as RegionCode,
    run_max_micros: row.runMaxMicros,
    suite_max_micros: row.suiteMaxMicros,
    day_max_micros: row.dayMaxMicros,
    currency: row.currency as BudgetOverrideRecord["currency"],
    status: row.status as BudgetOverrideRecord["status"],
    reason: row.reason,
    requested_by: row.requestedBy,
    approved_by: row.approvedBy,
    created_at_epoch_ms: row.createdAtEpochMs,
    expires_at_epoch_ms: row.expiresAtEpochMs,
  };
}

function mapSamplePackRow(row: typeof tbSamplePacks.$inferSelect): SamplePackRecord {
  return {
    pack_id: row.packId,
    fixture_id: row.fixtureId,
    region_code: row.regionCode as RegionCode,
    target_lang: row.targetLang as SamplePackRecord["target_lang"],
    status: row.status as SamplePackRecord["status"],
    moderation_passed: row.moderationPassed,
    g10_label_passed: row.g10LabelPassed,
    g11_loudness_passed: row.g11LoudnessPassed,
    integrated_lufs: row.integratedLufs,
    true_peak_dbtp: row.truePeakDbtp,
    signature_jws: row.signatureJws,
    pack_sha256: row.packSha256,
    size_bytes: row.sizeBytes,
    git_sha: row.gitSha,
    config_version: row.configVersion,
    created_at_epoch_ms: row.createdAtEpochMs,
  };
}

function mapReconciliationRow(row: typeof tbReconciliations.$inferSelect): ReconciliationReport {
  return {
    recon_id: row.reconId,
    region_code: row.regionCode as RegionCode,
    period_month: row.periodMonth,
    modeled_cost_micros: row.modeledCostMicros,
    actual_vendor_bill_micros: row.actualVendorBillMicros,
    cost_delta_ratio: row.costDeltaRatio,
    testbench_ttfa_p95_ms: row.testbenchTtfaP95Ms,
    prod_ttfa_p95_ms: row.prodTtfaP95Ms,
    latency_delta_ratio: row.latencyDeltaRatio,
    drift_alert_triggered: row.driftAlertTriggered,
    recompute_suggested: row.recomputeSuggested,
    created_at_epoch_ms: row.createdAtEpochMs,
  };
}

function mapQualEfficiencyRow(row: typeof tbQualEfficiency.$inferSelect): QualEfficiencyRecord {
  return {
    eval_id: row.evalId,
    fixture_id: row.fixtureId,
    region_code: row.regionCode as RegionCode,
    key_points_total: row.keyPointsTotal,
    key_points_covered: row.keyPointsCovered,
    program_duration_sec: row.programDurationSec,
    baseline_linear_duration_sec: row.baselineLinearDurationSec,
    info_gain_ratio: row.infoGainRatio,
    non_gating: row.nonGating as true,
    evaluated_at_epoch_ms: row.evaluatedAtEpochMs,
  };
}

function buildRunInsertValues(record: TestbenchRunRecord) {
  return {
    runId: record.run_id,
    runKind: record.run_kind,
    envMode: record.env_mode,
    regionCode: record.region_code,
    evidenceMode: record.evidence_mode,
    suiteRunId: record.suite_run_id,
    fixtureId: record.fixture_id,
    stopAtStep: record.stop_at_step,
    gitSha: record.git_sha,
    configVersion: record.config_version,
    status: record.status,
    ephemeralTaskId: record.ephemeral_task_id,
    startedAtEpochMs: record.started_at_epoch_ms,
    finishedAtEpochMs: record.finished_at_epoch_ms,
    durationMs: record.duration_ms,
    costMicros: record.cost_micros,
    retentionExpiresAtEpochMs: record.retention_expires_at_epoch_ms,
  };
}

function buildSuiteRunInsertValues(record: TestbenchSuiteRunRecord) {
  return {
    suiteRunId: record.suite_run_id,
    suiteName: record.suite_name,
    regionCode: record.region_code,
    envMode: record.env_mode,
    evidenceMode: record.evidence_mode,
    gitSha: record.git_sha,
    configVersion: record.config_version,
    status: record.status,
    passedCount: record.passed_count,
    failedCount: record.failed_count,
    incompleteCount: record.incomplete_count,
    costMicros: record.cost_micros,
    durationMs: record.duration_ms,
    reportSha256: record.report_sha256,
    startedAtEpochMs: record.started_at_epoch_ms,
    finishedAtEpochMs: record.finished_at_epoch_ms,
    retentionExpiresAtEpochMs: record.retention_expires_at_epoch_ms,
  };
}

const SUITE_RUN_PATCH_FIELDS: Readonly<Record<string, string>> = {
  suite_name: "suiteName",
  region_code: "regionCode",
  env_mode: "envMode",
  evidence_mode: "evidenceMode",
  git_sha: "gitSha",
  config_version: "configVersion",
  status: "status",
  passed_count: "passedCount",
  failed_count: "failedCount",
  incomplete_count: "incompleteCount",
  cost_micros: "costMicros",
  duration_ms: "durationMs",
  report_sha256: "reportSha256",
  started_at_epoch_ms: "startedAtEpochMs",
  finished_at_epoch_ms: "finishedAtEpochMs",
  retention_expires_at_epoch_ms: "retentionExpiresAtEpochMs",
};

const FAILURE_PATCH_FIELDS: Readonly<Record<string, string>> = {
  status: "status",
  assignee_actor_id: "assigneeActorId",
  category: "category",
  fix_commit_sha: "fixCommitSha",
  retest_run_id: "retestRunId",
  consecutive_vendor_failures: "consecutiveVendorFailures",
  suggest_runtime_flag_check: "suggestRuntimeFlagCheck",
  triage_due_epoch_ms: "triageDueEpochMs",
  triaged_at_epoch_ms: "triagedAtEpochMs",
  closed_at_epoch_ms: "closedAtEpochMs",
};

const WAIVER_PATCH_FIELDS: Readonly<Record<string, string>> = {
  status: "status",
  reason: "reason",
  impact_assessment: "impactAssessment",
  remediation_plan: "remediationPlan",
  approved_by: "approvedBy",
  retest_run_id: "retestRunId",
  retest_passed: "retestPassed",
  expires_at_epoch_ms: "expiresAtEpochMs",
};

const REVIEW_TASK_PATCH_FIELDS: Readonly<Record<string, string>> = {
  fixture_ids: "fixtureIds",
  required_reviewers_count: "requiredReviewersCount",
  assigned_reviewers: "assignedReviewers",
  status: "status",
  deadline_epoch_ms: "deadlineEpochMs",
};

function createRunRepos(db: TestbenchPgDb, nowFn: () => number) {
  return {
    runs: {
      async create(record: TestbenchRunRecord): Promise<TestbenchRunRecord> {
        const values = buildRunInsertValues(record);
        const rows = await db
          .insert(tbRuns)
          .values(values)
          .onConflictDoUpdate({ target: tbRuns.runId, set: values })
          .returning();
        return rows[0] ? mapRunRow(rows[0]) : record;
      },
      async getById(runId: string): Promise<TestbenchRunRecord | null> {
        const rows = await db.select().from(tbRuns).where(eq(tbRuns.runId, runId)).limit(1);
        return rows[0] ? mapRunRow(rows[0]) : null;
      },
      async list(filter?: {
        readonly regionCode?: RegionCode;
        readonly limit?: number;
      }): Promise<readonly TestbenchRunRecord[]> {
        const safeLimit = normalizeLimit(filter?.limit);
        if (safeLimit === 0) {
          return [];
        }
        const whereClause = filter?.regionCode
          ? eq(tbRuns.regionCode, filter.regionCode)
          : undefined;
        const base = db.select().from(tbRuns).where(whereClause).orderBy(desc(tbRuns.rowSeq));
        const rows = safeLimit !== null ? await base.limit(safeLimit) : await base;
        return rows.map(mapRunRow);
      },
    },

    run_steps: {
      async append(step: TestbenchRunStepRecord): Promise<TestbenchRunStepRecord> {
        const rows = await db
          .insert(tbRunSteps)
          .values({
            stepId: step.step_id,
            runId: step.run_id,
            stepName: step.step_name,
            seq: step.seq,
            status: step.status,
            providerId: step.provider_id,
            modelId: step.model_id,
            durationMs: step.duration_ms,
            costMicros: step.cost_micros,
            inputSummary: step.input_summary,
            outputSummary: step.output_summary,
            errorCode: step.error_code,
            errorMessage: step.error_message,
          })
          .returning();
        return rows[0] ? mapRunStepRow(rows[0]) : step;
      },
      async listByRunId(runId: string): Promise<readonly TestbenchRunStepRecord[]> {
        const rows = await db
          .select()
          .from(tbRunSteps)
          .where(eq(tbRunSteps.runId, runId))
          .orderBy(asc(tbRunSteps.rowSeq));
        return rows.map(mapRunStepRow);
      },
      async getByRunAndStep(
        runId: string,
        stepName: string,
      ): Promise<TestbenchRunStepRecord | null> {
        const rows = await db
          .select()
          .from(tbRunSteps)
          .where(and(eq(tbRunSteps.runId, runId), eq(tbRunSteps.stepName, stepName)))
          .orderBy(asc(tbRunSteps.rowSeq))
          .limit(1);
        return rows[0] ? mapRunStepRow(rows[0]) : null;
      },
    },

    run_artifacts: {
      async put(artifact: TestbenchRunArtifactRecord): Promise<TestbenchRunArtifactRecord> {
        const values = {
          artifactId: artifact.artifact_id,
          runId: artifact.run_id,
          artifactKey: artifact.artifact_key,
          kind: artifact.kind,
          objectKey: artifact.object_key,
          sizeBytes: artifact.size_bytes,
          sha256: artifact.sha256,
          signedUrlTtlSec: artifact.signed_url_ttl_sec,
          meta: artifact.meta,
          createdAtEpochMs: artifact.created_at_epoch_ms,
          expiresAtEpochMs: artifact.expires_at_epoch_ms,
        };
        const rows = await db
          .insert(tbRunArtifacts)
          .values(values)
          .onConflictDoUpdate({
            target: [tbRunArtifacts.runId, tbRunArtifacts.artifactKey],
            set: values,
          })
          .returning();
        return rows[0] ? mapRunArtifactRow(rows[0]) : artifact;
      },
      async getByRunAndKey(
        runId: string,
        artifactKey: string,
      ): Promise<TestbenchRunArtifactRecord | null> {
        const rows = await db
          .select()
          .from(tbRunArtifacts)
          .where(and(eq(tbRunArtifacts.runId, runId), eq(tbRunArtifacts.artifactKey, artifactKey)))
          .limit(1);
        return rows[0] ? mapRunArtifactRow(rows[0]) : null;
      },
      async listByRunId(runId: string): Promise<readonly TestbenchRunArtifactRecord[]> {
        const rows = await db
          .select()
          .from(tbRunArtifacts)
          .where(eq(tbRunArtifacts.runId, runId))
          .orderBy(asc(tbRunArtifacts.rowSeq));
        return rows.map(mapRunArtifactRow);
      },
      async listExpiredObjectKeys(nowEpochMs = nowFn()): Promise<readonly string[]> {
        const safeNow = assertValidEpochMs(nowEpochMs);
        const expiredRunRows = await db
          .select({ runId: tbRuns.runId })
          .from(tbRuns)
          .where(lte(tbRuns.retentionExpiresAtEpochMs, safeNow));
        const expiredRunIds = expiredRunRows.map((r) => r.runId);
        const condition =
          expiredRunIds.length > 0
            ? or(
                lte(tbRunArtifacts.expiresAtEpochMs, safeNow),
                inArray(tbRunArtifacts.runId, expiredRunIds),
              )
            : lte(tbRunArtifacts.expiresAtEpochMs, safeNow);
        const rows = await db
          .select({ objectKey: tbRunArtifacts.objectKey })
          .from(tbRunArtifacts)
          .where(condition);
        return rows.map((r) => r.objectKey);
      },
    },
  };
}

function createSuiteAndGateRepos(db: TestbenchPgDb) {
  return {
    suite_runs: {
      async create(record: TestbenchSuiteRunRecord): Promise<TestbenchSuiteRunRecord> {
        const values = buildSuiteRunInsertValues(record);
        const rows = await db
          .insert(tbSuiteRuns)
          .values(values)
          .onConflictDoUpdate({ target: tbSuiteRuns.suiteRunId, set: values })
          .returning();
        return rows[0] ? mapSuiteRunRow(rows[0]) : record;
      },
      async getById(suiteRunId: string): Promise<TestbenchSuiteRunRecord | null> {
        const rows = await db
          .select()
          .from(tbSuiteRuns)
          .where(eq(tbSuiteRuns.suiteRunId, suiteRunId))
          .limit(1);
        return rows[0] ? mapSuiteRunRow(rows[0]) : null;
      },
      async list(filter?: {
        readonly regionCode?: RegionCode;
        readonly limit?: number;
      }): Promise<readonly TestbenchSuiteRunRecord[]> {
        const safeLimit = normalizeLimit(filter?.limit);
        if (safeLimit === 0) {
          return [];
        }
        const whereClause = filter?.regionCode
          ? eq(tbSuiteRuns.regionCode, filter.regionCode)
          : undefined;
        const base = db
          .select()
          .from(tbSuiteRuns)
          .where(whereClause)
          .orderBy(desc(tbSuiteRuns.rowSeq));
        const rows = safeLimit !== null ? await base.limit(safeLimit) : await base;
        return rows.map(mapSuiteRunRow);
      },
      async update(
        suiteRunId: string,
        patch: Partial<TestbenchSuiteRunRecord>,
      ): Promise<TestbenchSuiteRunRecord | null> {
        const updates = pickPatchFields(patch, SUITE_RUN_PATCH_FIELDS);
        if (Object.keys(updates).length === 0) {
          return this.getById(suiteRunId);
        }
        const rows = await db
          .update(tbSuiteRuns)
          .set(updates)
          .where(eq(tbSuiteRuns.suiteRunId, suiteRunId))
          .returning();
        return rows[0] ? mapSuiteRunRow(rows[0]) : null;
      },
    },

    gate_results: {
      async appendMany(records: readonly TestbenchGateResultRecord[]): Promise<void> {
        if (records.length === 0) {
          return;
        }
        await db.insert(tbGateResults).values(
          records.map((r) => ({
            gateResultId: r.gate_result_id,
            suiteRunId: r.suite_run_id,
            gateId: r.gate_id,
            regionCode: r.region_code,
            metricName: r.metric_name,
            metricValue: r.metric_value,
            thresholdValue: r.threshold_value,
            conclusion: r.conclusion,
            passed: r.passed,
            evidenceMode: r.evidence_mode,
            detail: r.detail,
            failedFixtureIds: [...r.failed_fixture_ids],
            evaluatedAtEpochMs: r.evaluated_at_epoch_ms,
            retentionExpiresAtEpochMs: r.retention_expires_at_epoch_ms,
          })),
        );
      },
      async listBySuiteRunId(suiteRunId: string): Promise<readonly TestbenchGateResultRecord[]> {
        const rows = await db
          .select()
          .from(tbGateResults)
          .where(eq(tbGateResults.suiteRunId, suiteRunId))
          .orderBy(asc(tbGateResults.rowSeq));
        return rows.map(mapGateResultRow);
      },
      async listByRegion(regionCode: RegionCode): Promise<readonly TestbenchGateResultRecord[]> {
        const rows = await db
          .select()
          .from(tbGateResults)
          .where(eq(tbGateResults.regionCode, regionCode))
          .orderBy(asc(tbGateResults.rowSeq));
        return rows.map(mapGateResultRow);
      },
    },

    vendor_calls: {
      async append(record: TestbenchVendorCallRecord): Promise<TestbenchVendorCallRecord> {
        const rows = await db
          .insert(tbVendorCalls)
          .values({
            callId: record.call_id,
            runId: record.run_id,
            vendorId: record.vendor_id,
            modelId: record.model_id,
            taskKind: record.task_kind,
            durationMs: record.duration_ms,
            costMicros: record.cost_micros,
            recordedAtEpochMs: record.recorded_at_epoch_ms,
          })
          .returning();
        return rows[0] ? mapVendorCallRow(rows[0]) : record;
      },
      async listByRunId(runId: string): Promise<readonly TestbenchVendorCallRecord[]> {
        const rows = await db
          .select()
          .from(tbVendorCalls)
          .where(eq(tbVendorCalls.runId, runId))
          .orderBy(asc(tbVendorCalls.rowSeq));
        return rows.map(mapVendorCallRow);
      },
    },
  };
}

function createOpsRepos(db: TestbenchPgDb) {
  return {
    failures: {
      async create(record: FailureRecord): Promise<FailureRecord> {
        const values = {
          failureId: record.failure_id,
          gateId: record.gate_id,
          suiteRunId: record.suite_run_id,
          suiteName: record.suite_name,
          regionCode: record.region_code,
          status: record.status,
          assigneeActorId: record.assignee_actor_id,
          category: record.category,
          fixCommitSha: record.fix_commit_sha,
          retestRunId: record.retest_run_id,
          consecutiveVendorFailures: record.consecutive_vendor_failures,
          suggestRuntimeFlagCheck: record.suggest_runtime_flag_check,
          createdAtEpochMs: record.created_at_epoch_ms,
          triageDueEpochMs: record.triage_due_epoch_ms,
          triagedAtEpochMs: record.triaged_at_epoch_ms,
          closedAtEpochMs: record.closed_at_epoch_ms,
        };
        const rows = await db
          .insert(tbFailures)
          .values(values)
          .onConflictDoUpdate({ target: tbFailures.failureId, set: values })
          .returning();
        return rows[0] ? mapFailureRow(rows[0]) : record;
      },
      async getById(failureId: string): Promise<FailureRecord | null> {
        const rows = await db
          .select()
          .from(tbFailures)
          .where(eq(tbFailures.failureId, failureId))
          .limit(1);
        return rows[0] ? mapFailureRow(rows[0]) : null;
      },
      async list(filter?: {
        readonly regionCode?: RegionCode;
        readonly gateId?: FailureRecord["gate_id"];
      }): Promise<readonly FailureRecord[]> {
        const conditions = [];
        if (filter?.regionCode) {
          conditions.push(eq(tbFailures.regionCode, filter.regionCode));
        }
        if (filter?.gateId) {
          conditions.push(eq(tbFailures.gateId, filter.gateId));
        }
        const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
        const rows = await db
          .select()
          .from(tbFailures)
          .where(whereClause)
          .orderBy(asc(tbFailures.rowSeq));
        return rows.map(mapFailureRow);
      },
      async update(
        failureId: string,
        patch: Partial<FailureRecord>,
      ): Promise<FailureRecord | null> {
        const updates = pickPatchFields(patch, FAILURE_PATCH_FIELDS);
        if (Object.keys(updates).length === 0) {
          return this.getById(failureId);
        }
        const rows = await db
          .update(tbFailures)
          .set(updates)
          .where(eq(tbFailures.failureId, failureId))
          .returning();
        return rows[0] ? mapFailureRow(rows[0]) : null;
      },
    },

    waivers: {
      async create(record: WaiverRecord): Promise<WaiverRecord> {
        const values = {
          waiverId: record.waiver_id,
          gateId: record.gate_id,
          subjectVersion: record.subject_version,
          regionCode: record.region_code,
          status: record.status,
          reason: record.reason,
          impactAssessment: record.impact_assessment,
          remediationPlan: record.remediation_plan,
          requestedBy: record.requested_by,
          approvedBy: record.approved_by,
          retestRunId: record.retest_run_id,
          retestPassed: record.retest_passed,
          createdAtEpochMs: record.created_at_epoch_ms,
          expiresAtEpochMs: record.expires_at_epoch_ms,
        };
        const rows = await db
          .insert(tbWaivers)
          .values(values)
          .onConflictDoUpdate({ target: tbWaivers.waiverId, set: values })
          .returning();
        return rows[0] ? mapWaiverRow(rows[0]) : record;
      },
      async getById(waiverId: string): Promise<WaiverRecord | null> {
        const rows = await db
          .select()
          .from(tbWaivers)
          .where(eq(tbWaivers.waiverId, waiverId))
          .limit(1);
        return rows[0] ? mapWaiverRow(rows[0]) : null;
      },
      async list(filter?: { readonly regionCode?: RegionCode }): Promise<readonly WaiverRecord[]> {
        const whereClause = filter?.regionCode
          ? eq(tbWaivers.regionCode, filter.regionCode)
          : undefined;
        const rows = await db
          .select()
          .from(tbWaivers)
          .where(whereClause)
          .orderBy(asc(tbWaivers.rowSeq));
        return rows.map(mapWaiverRow);
      },
      async update(waiverId: string, patch: Partial<WaiverRecord>): Promise<WaiverRecord | null> {
        const updates = pickPatchFields(patch, WAIVER_PATCH_FIELDS);
        if (Object.keys(updates).length === 0) {
          return this.getById(waiverId);
        }
        const rows = await db
          .update(tbWaivers)
          .set(updates)
          .where(eq(tbWaivers.waiverId, waiverId))
          .returning();
        return rows[0] ? mapWaiverRow(rows[0]) : null;
      },
    },

    baselines: {
      async upsert(record: BaselineRecord): Promise<BaselineRecord> {
        return db.transaction(async (tx) => {
          if (record.active) {
            await tx
              .update(tbBaselines)
              .set({ active: false })
              .where(
                and(eq(tbBaselines.regionCode, record.region_code), eq(tbBaselines.active, true)),
              );
          }
          const values = {
            baselineId: record.baseline_id,
            regionCode: record.region_code,
            gitSha: record.git_sha,
            configVersion: record.config_version,
            active: record.active,
            ttfaP95Ms: record.ttfa_p95_ms,
            costPerMinMicros: record.cost_per_min_micros,
            activatedAtEpochMs: record.activated_at_epoch_ms,
          };
          const rows = await tx
            .insert(tbBaselines)
            .values(values)
            .onConflictDoUpdate({ target: tbBaselines.baselineId, set: values })
            .returning();
          return rows[0] ? mapBaselineRow(rows[0]) : record;
        });
      },
      async getActiveByRegion(regionCode: RegionCode): Promise<BaselineRecord | null> {
        const rows = await db
          .select()
          .from(tbBaselines)
          .where(and(eq(tbBaselines.regionCode, regionCode), eq(tbBaselines.active, true)))
          .limit(1);
        return rows[0] ? mapBaselineRow(rows[0]) : null;
      },
      async list(regionCode?: RegionCode): Promise<readonly BaselineRecord[]> {
        const whereClause = regionCode ? eq(tbBaselines.regionCode, regionCode) : undefined;
        const rows = await db
          .select()
          .from(tbBaselines)
          .where(whereClause)
          .orderBy(asc(tbBaselines.rowSeq));
        return rows.map(mapBaselineRow);
      },
    },

    recordings: {
      async upsert(record: RecordingRecord): Promise<RecordingRecord> {
        const values = {
          recordingId: record.recording_id,
          vendorId: record.vendor_id,
          modelOrVoiceVersion: record.model_or_voice_version,
          adapterVersion: record.adapter_version,
          fixtureId: record.fixture_id,
          regionCode: record.region_code,
          freshnessStatus: record.freshness_status,
          maxAgeHours: record.max_age_hours,
          recordedAtEpochMs: record.recorded_at_epoch_ms,
          expiresAtEpochMs: record.expires_at_epoch_ms,
          diffSummary: record.diff_summary,
        };
        const rows = await db
          .insert(tbRecordings)
          .values(values)
          .onConflictDoUpdate({ target: tbRecordings.recordingId, set: values })
          .returning();
        return rows[0] ? mapRecordingRow(rows[0]) : record;
      },
      async getById(recordingId: string): Promise<RecordingRecord | null> {
        const rows = await db
          .select()
          .from(tbRecordings)
          .where(eq(tbRecordings.recordingId, recordingId))
          .limit(1);
        return rows[0] ? mapRecordingRow(rows[0]) : null;
      },
      async list(regionCode?: RegionCode): Promise<readonly RecordingRecord[]> {
        const whereClause = regionCode ? eq(tbRecordings.regionCode, regionCode) : undefined;
        const rows = await db
          .select()
          .from(tbRecordings)
          .where(whereClause)
          .orderBy(asc(tbRecordings.rowSeq));
        return rows.map(mapRecordingRow);
      },
    },
  };
}

function createGovernanceRepos(db: TestbenchPgDb) {
  return {
    review_tasks: {
      async create(record: ReviewTaskRecord): Promise<ReviewTaskRecord> {
        const values = {
          taskId: record.task_id,
          kind: record.kind,
          regionCode: record.region_code,
          fixtureIds: [...record.fixture_ids],
          requiredReviewersCount: record.required_reviewers_count,
          assignedReviewers: [...record.assigned_reviewers],
          blindPairSeed: record.blind_pair_seed,
          status: record.status,
          createdBy: record.created_by,
          createdAtEpochMs: record.created_at_epoch_ms,
          deadlineEpochMs: record.deadline_epoch_ms,
        };
        const rows = await db
          .insert(tbReviewTasks)
          .values(values)
          .onConflictDoUpdate({ target: tbReviewTasks.taskId, set: values })
          .returning();
        return rows[0] ? mapReviewTaskRow(rows[0]) : record;
      },
      async getById(taskId: string): Promise<ReviewTaskRecord | null> {
        const rows = await db
          .select()
          .from(tbReviewTasks)
          .where(eq(tbReviewTasks.taskId, taskId))
          .limit(1);
        return rows[0] ? mapReviewTaskRow(rows[0]) : null;
      },
      async list(regionCode?: RegionCode): Promise<readonly ReviewTaskRecord[]> {
        const whereClause = regionCode ? eq(tbReviewTasks.regionCode, regionCode) : undefined;
        const rows = await db
          .select()
          .from(tbReviewTasks)
          .where(whereClause)
          .orderBy(asc(tbReviewTasks.rowSeq));
        return rows.map(mapReviewTaskRow);
      },
      async update(
        taskId: string,
        patch: Partial<ReviewTaskRecord>,
      ): Promise<ReviewTaskRecord | null> {
        const updates = pickPatchFields(patch, REVIEW_TASK_PATCH_FIELDS);
        if (Object.keys(updates).length === 0) {
          return this.getById(taskId);
        }
        const rows = await db
          .update(tbReviewTasks)
          .set(updates)
          .where(eq(tbReviewTasks.taskId, taskId))
          .returning();
        return rows[0] ? mapReviewTaskRow(rows[0]) : null;
      },
    },

    review_scores: {
      async append(record: ReviewScoreRecord): Promise<ReviewScoreRecord> {
        const rows = await db
          .insert(tbReviewScores)
          .values({
            scoreId: record.score_id,
            taskId: record.task_id,
            fixtureId: record.fixture_id,
            reviewerId: record.reviewer_id,
            blindSlot: record.blind_slot,
            score: record.score,
            rubricVersion: record.rubric_version,
            submittedAtEpochMs: record.submitted_at_epoch_ms,
          })
          .returning();
        return rows[0] ? mapReviewScoreRow(rows[0]) : record;
      },
      async listByTaskId(taskId: string): Promise<readonly ReviewScoreRecord[]> {
        const rows = await db
          .select()
          .from(tbReviewScores)
          .where(eq(tbReviewScores.taskId, taskId))
          .orderBy(asc(tbReviewScores.rowSeq));
        return rows.map(mapReviewScoreRow);
      },
    },

    thresholds: {
      async upsert(record: ThresholdRecord): Promise<ThresholdRecord> {
        const values = {
          thresholdId: record.threshold_id,
          gateId: record.gate_id,
          regionCode: record.region_code,
          metricName: record.metric_name,
          value: record.value,
          unitLabel: record.unit_label,
          status: record.status,
          calibrationReportRef: record.calibration_report_ref,
          effectiveAtEpochMs: record.effective_at_epoch_ms,
          approvedBy: record.approved_by,
          previousValue: record.previous_value,
        };
        const rows = await db
          .insert(tbThresholds)
          .values(values)
          .onConflictDoUpdate({ target: tbThresholds.thresholdId, set: values })
          .returning();
        return rows[0] ? mapThresholdRow(rows[0]) : record;
      },
      async getById(thresholdId: string): Promise<ThresholdRecord | null> {
        const rows = await db
          .select()
          .from(tbThresholds)
          .where(eq(tbThresholds.thresholdId, thresholdId))
          .limit(1);
        return rows[0] ? mapThresholdRow(rows[0]) : null;
      },
      async list(regionCode?: RegionCode): Promise<readonly ThresholdRecord[]> {
        const whereClause = regionCode ? eq(tbThresholds.regionCode, regionCode) : undefined;
        const rows = await db
          .select()
          .from(tbThresholds)
          .where(whereClause)
          .orderBy(asc(tbThresholds.rowSeq));
        return rows.map(mapThresholdRow);
      },
    },

    tb_audit: {
      async append(entry: TestbenchAuditEntry): Promise<TestbenchAuditEntry> {
        const rows = await db
          .insert(tbAudit)
          .values({
            auditId: entry.audit_id,
            actorId: entry.actor_id,
            actorRole: entry.actor_role,
            action: entry.action,
            regionCode: entry.region_code,
            targetId: entry.target_id,
            reason: entry.reason,
            detailRedacted: entry.detail_redacted,
            retentionHours: entry.retention_hours,
            createdAtEpochMs: entry.created_at_epoch_ms,
            retentionExpiresAtEpochMs: entry.retention_expires_at_epoch_ms,
          })
          .returning();
        return rows[0] ? mapAuditRow(rows[0]) : entry;
      },
      async list(filter?: {
        readonly regionCode?: RegionCode;
        readonly limit?: number;
      }): Promise<readonly TestbenchAuditEntry[]> {
        const safeLimit = normalizeLimit(filter?.limit);
        if (safeLimit === 0) {
          return [];
        }
        const whereClause = filter?.regionCode
          ? eq(tbAudit.regionCode, filter.regionCode)
          : undefined;
        const base = db.select().from(tbAudit).where(whereClause).orderBy(desc(tbAudit.rowSeq));
        const rows = safeLimit !== null ? await base.limit(safeLimit) : await base;
        return rows.map(mapAuditRow);
      },
    },

    client_results: {
      async append(record: ClientResultsRecord): Promise<ClientResultsRecord> {
        const rows = await db
          .insert(tbClientResults)
          .values({
            importId: record.import_id,
            source: record.source,
            regionCode: record.region_code,
            appBuildNumber: record.app_build_number,
            clientBundleVersion: record.client_bundle_version,
            gitSha: record.git_sha,
            executedAtEpochMs: record.executed_at_epoch_ms,
            freshnessTtlHours: record.freshness_ttl_hours,
            expiresAtEpochMs: record.expires_at_epoch_ms,
            importedAtEpochMs: record.imported_at_epoch_ms,
            gateResults: [...record.gate_results],
          })
          .returning();
        return rows[0] ? mapClientResultRow(rows[0]) : record;
      },
      async getLatestByRegion(regionCode: RegionCode): Promise<ClientResultsRecord | null> {
        const rows = await db
          .select()
          .from(tbClientResults)
          .where(eq(tbClientResults.regionCode, regionCode))
          .orderBy(desc(tbClientResults.rowSeq))
          .limit(1);
        return rows[0] ? mapClientResultRow(rows[0]) : null;
      },
      async list(regionCode?: RegionCode): Promise<readonly ClientResultsRecord[]> {
        const whereClause = regionCode ? eq(tbClientResults.regionCode, regionCode) : undefined;
        const rows = await db
          .select()
          .from(tbClientResults)
          .where(whereClause)
          .orderBy(asc(tbClientResults.rowSeq));
        return rows.map(mapClientResultRow);
      },
    },

    attestations: {
      async save(record: SignedGateAttestationV1Record): Promise<SignedGateAttestationV1Record> {
        const values = {
          attestationId: record.attestation_id,
          jwsCompact: record.jws_compact,
          regionCode: record.payload.region_code,
          subjectCommit: record.payload.subject.commit,
          subjectBuildNumber: record.payload.subject.build_number ?? null,
          subjectVersion: record.payload.subject.version,
          payload: record.payload,
          retentionExpiresAtEpochMs: record.retention_expires_at_epoch_ms,
        };
        const rows = await db
          .insert(tbAttestations)
          .values(values)
          .onConflictDoUpdate({ target: tbAttestations.attestationId, set: values })
          .returning();
        return rows[0] ? mapAttestationRow(rows[0]) : record;
      },
      async getById(attestationId: string): Promise<SignedGateAttestationV1Record | null> {
        const rows = await db
          .select()
          .from(tbAttestations)
          .where(eq(tbAttestations.attestationId, attestationId))
          .limit(1);
        return rows[0] ? mapAttestationRow(rows[0]) : null;
      },
      async query(filter?: {
        readonly commit?: string;
        readonly build?: string;
        readonly config?: string;
        readonly regionCode?: RegionCode;
      }): Promise<readonly SignedGateAttestationV1Record[]> {
        const conditions = [];
        if (filter?.regionCode !== undefined) {
          conditions.push(eq(tbAttestations.regionCode, filter.regionCode));
        }
        if (filter?.commit !== undefined) {
          conditions.push(eq(tbAttestations.subjectCommit, filter.commit));
        }
        if (filter?.build !== undefined) {
          conditions.push(eq(tbAttestations.subjectBuildNumber, filter.build));
        }
        if (filter?.config !== undefined) {
          conditions.push(eq(tbAttestations.subjectVersion, filter.config));
        }
        const whereClause = conditions.length > 0 ? and(...conditions) : undefined;
        const rows = await db
          .select()
          .from(tbAttestations)
          .where(whereClause)
          .orderBy(asc(tbAttestations.rowSeq));
        return rows.map(mapAttestationRow);
      },
    },
  };
}

function createBudgetAndSampleRepos(db: TestbenchPgDb, nowFn: () => number) {
  return {
    budget_ledger: {
      async append(entry: BudgetLedgerEntry): Promise<BudgetLedgerEntry> {
        const rows = await db
          .insert(tbBudgetLedger)
          .values({
            ledgerId: entry.ledger_id,
            regionCode: entry.region_code,
            suiteRunId: entry.suite_run_id,
            runId: entry.run_id,
            vendorId: entry.vendor_id,
            modelCategory: entry.model_category,
            costMicros: entry.cost_micros,
            debitMc: entry.debit_mc,
            currency: entry.currency,
            recordedAtEpochMs: entry.recorded_at_epoch_ms,
          })
          .returning();
        return rows[0] ? mapBudgetLedgerRow(rows[0]) : entry;
      },
      async list(regionCode?: RegionCode): Promise<readonly BudgetLedgerEntry[]> {
        const whereClause = regionCode ? eq(tbBudgetLedger.regionCode, regionCode) : undefined;
        const rows = await db
          .select()
          .from(tbBudgetLedger)
          .where(whereClause)
          .orderBy(asc(tbBudgetLedger.rowSeq));
        return rows.map(mapBudgetLedgerRow);
      },
    },

    budget_overrides: {
      async create(record: BudgetOverrideRecord): Promise<BudgetOverrideRecord> {
        const values = {
          overrideId: record.override_id,
          regionCode: record.region_code,
          runMaxMicros: record.run_max_micros,
          suiteMaxMicros: record.suite_max_micros,
          dayMaxMicros: record.day_max_micros,
          currency: record.currency,
          status: record.status,
          reason: record.reason,
          requestedBy: record.requested_by,
          approvedBy: record.approved_by,
          createdAtEpochMs: record.created_at_epoch_ms,
          expiresAtEpochMs: record.expires_at_epoch_ms,
        };
        const rows = await db
          .insert(tbBudgetOverrides)
          .values(values)
          .onConflictDoUpdate({ target: tbBudgetOverrides.overrideId, set: values })
          .returning();
        return rows[0] ? mapBudgetOverrideRow(rows[0]) : record;
      },
      async listActive(
        regionCode: RegionCode,
        nowEpochMs = nowFn(),
      ): Promise<readonly BudgetOverrideRecord[]> {
        const safeNow = assertValidEpochMs(nowEpochMs);
        const rows = await db
          .select()
          .from(tbBudgetOverrides)
          .where(
            and(
              eq(tbBudgetOverrides.regionCode, regionCode),
              eq(tbBudgetOverrides.status, "active"),
              gt(tbBudgetOverrides.expiresAtEpochMs, safeNow),
            ),
          )
          .orderBy(asc(tbBudgetOverrides.rowSeq));
        return rows.map(mapBudgetOverrideRow);
      },
      async list(regionCode?: RegionCode): Promise<readonly BudgetOverrideRecord[]> {
        const whereClause = regionCode ? eq(tbBudgetOverrides.regionCode, regionCode) : undefined;
        const rows = await db
          .select()
          .from(tbBudgetOverrides)
          .where(whereClause)
          .orderBy(asc(tbBudgetOverrides.rowSeq));
        return rows.map(mapBudgetOverrideRow);
      },
    },

    sample_packs: {
      async save(record: SamplePackRecord): Promise<SamplePackRecord> {
        const values = {
          packId: record.pack_id,
          fixtureId: record.fixture_id,
          regionCode: record.region_code,
          targetLang: record.target_lang,
          status: record.status,
          moderationPassed: record.moderation_passed,
          g10LabelPassed: record.g10_label_passed,
          g11LoudnessPassed: record.g11_loudness_passed,
          integratedLufs: record.integrated_lufs,
          truePeakDbtp: record.true_peak_dbtp,
          signatureJws: record.signature_jws,
          packSha256: record.pack_sha256,
          sizeBytes: record.size_bytes,
          gitSha: record.git_sha,
          configVersion: record.config_version,
          createdAtEpochMs: record.created_at_epoch_ms,
        };
        const rows = await db
          .insert(tbSamplePacks)
          .values(values)
          .onConflictDoUpdate({ target: tbSamplePacks.packId, set: values })
          .returning();
        return rows[0] ? mapSamplePackRow(rows[0]) : record;
      },
      async getById(packId: string): Promise<SamplePackRecord | null> {
        const rows = await db
          .select()
          .from(tbSamplePacks)
          .where(eq(tbSamplePacks.packId, packId))
          .limit(1);
        return rows[0] ? mapSamplePackRow(rows[0]) : null;
      },
      async list(regionCode?: RegionCode): Promise<readonly SamplePackRecord[]> {
        const whereClause = regionCode ? eq(tbSamplePacks.regionCode, regionCode) : undefined;
        const rows = await db
          .select()
          .from(tbSamplePacks)
          .where(whereClause)
          .orderBy(asc(tbSamplePacks.rowSeq));
        return rows.map(mapSamplePackRow);
      },
    },

    reconciliations: {
      async append(report: ReconciliationReport): Promise<ReconciliationReport> {
        const rows = await db
          .insert(tbReconciliations)
          .values({
            reconId: report.recon_id,
            regionCode: report.region_code,
            periodMonth: report.period_month,
            modeledCostMicros: report.modeled_cost_micros,
            actualVendorBillMicros: report.actual_vendor_bill_micros,
            costDeltaRatio: report.cost_delta_ratio,
            testbenchTtfaP95Ms: report.testbench_ttfa_p95_ms,
            prodTtfaP95Ms: report.prod_ttfa_p95_ms,
            latencyDeltaRatio: report.latency_delta_ratio,
            driftAlertTriggered: report.drift_alert_triggered,
            recomputeSuggested: report.recompute_suggested,
            createdAtEpochMs: report.created_at_epoch_ms,
          })
          .returning();
        return rows[0] ? mapReconciliationRow(rows[0]) : report;
      },
      async list(regionCode?: RegionCode): Promise<readonly ReconciliationReport[]> {
        const whereClause = regionCode ? eq(tbReconciliations.regionCode, regionCode) : undefined;
        const rows = await db
          .select()
          .from(tbReconciliations)
          .where(whereClause)
          .orderBy(asc(tbReconciliations.rowSeq));
        return rows.map(mapReconciliationRow);
      },
    },

    qual_efficiency: {
      async append(record: QualEfficiencyRecord): Promise<QualEfficiencyRecord> {
        const rows = await db
          .insert(tbQualEfficiency)
          .values({
            evalId: record.eval_id,
            fixtureId: record.fixture_id,
            regionCode: record.region_code,
            keyPointsTotal: record.key_points_total,
            keyPointsCovered: record.key_points_covered,
            programDurationSec: record.program_duration_sec,
            baselineLinearDurationSec: record.baseline_linear_duration_sec,
            infoGainRatio: record.info_gain_ratio,
            nonGating: record.non_gating,
            evaluatedAtEpochMs: record.evaluated_at_epoch_ms,
          })
          .returning();
        return rows[0] ? mapQualEfficiencyRow(rows[0]) : record;
      },
      async list(regionCode?: RegionCode): Promise<readonly QualEfficiencyRecord[]> {
        const whereClause = regionCode ? eq(tbQualEfficiency.regionCode, regionCode) : undefined;
        const rows = await db
          .select()
          .from(tbQualEfficiency)
          .where(whereClause)
          .orderBy(asc(tbQualEfficiency.rowSeq));
        return rows.map(mapQualEfficiencyRow);
      },
    },
  };
}

async function purgeDependentRunRows(
  tx: Parameters<Parameters<TestbenchPgDb["transaction"]>[0]>[0],
  purgedRunIds: readonly string[],
  purgedSuiteRunIds: readonly string[],
  safeNow: number,
): Promise<number> {
  const cutoffThirtyDays = safeNow - THIRTY_DAYS_MS;
  if (purgedRunIds.length > 0) {
    await tx.delete(tbRunSteps).where(inArray(tbRunSteps.runId, purgedRunIds));
  }
  const artifactCond =
    purgedRunIds.length > 0
      ? or(
          lte(tbRunArtifacts.expiresAtEpochMs, safeNow),
          inArray(tbRunArtifacts.runId, purgedRunIds),
        )
      : lte(tbRunArtifacts.expiresAtEpochMs, safeNow);
  const purgedArtifacts = await tx
    .delete(tbRunArtifacts)
    .where(artifactCond)
    .returning({ artifactId: tbRunArtifacts.artifactId });

  const vendorCond =
    purgedRunIds.length > 0
      ? or(
          lte(tbVendorCalls.recordedAtEpochMs, cutoffThirtyDays),
          inArray(tbVendorCalls.runId, purgedRunIds),
        )
      : lte(tbVendorCalls.recordedAtEpochMs, cutoffThirtyDays);
  await tx.delete(tbVendorCalls).where(vendorCond);

  const ledgerParts = [lte(tbBudgetLedger.recordedAtEpochMs, cutoffThirtyDays)];
  if (purgedRunIds.length > 0) {
    ledgerParts.push(inArray(tbBudgetLedger.runId, purgedRunIds));
  }
  if (purgedSuiteRunIds.length > 0) {
    ledgerParts.push(inArray(tbBudgetLedger.suiteRunId, purgedSuiteRunIds));
  }
  await tx.delete(tbBudgetLedger).where(or(...ledgerParts));
  return purgedArtifacts.length;
}

async function executePgPurgeExpired(
  db: TestbenchPgDb,
  nowEpochMs: number,
): Promise<RetentionCleanupReport> {
  const safeNow = assertValidEpochMs(nowEpochMs);
  return db.transaction(async (tx) => {
    const purgedRuns = await tx
      .delete(tbRuns)
      .where(lte(tbRuns.retentionExpiresAtEpochMs, safeNow))
      .returning({ runId: tbRuns.runId });
    const purgedSuiteRuns = await tx
      .delete(tbSuiteRuns)
      .where(lte(tbSuiteRuns.retentionExpiresAtEpochMs, safeNow))
      .returning({ suiteRunId: tbSuiteRuns.suiteRunId });
    const purgedArtifactsCount = await purgeDependentRunRows(
      tx,
      purgedRuns.map((r) => r.runId),
      purgedSuiteRuns.map((s) => s.suiteRunId),
      safeNow,
    );
    const purgedGateResults = await tx
      .delete(tbGateResults)
      .where(lte(tbGateResults.retentionExpiresAtEpochMs, safeNow))
      .returning({ gateResultId: tbGateResults.gateResultId });
    const purgedAttestations = await tx
      .delete(tbAttestations)
      .where(lte(tbAttestations.retentionExpiresAtEpochMs, safeNow))
      .returning({ attestationId: tbAttestations.attestationId });
    const purgedAudit = await tx
      .delete(tbAudit)
      .where(lte(tbAudit.retentionExpiresAtEpochMs, safeNow))
      .returning({ auditId: tbAudit.auditId });
    const purgedRecordings = await tx
      .delete(tbRecordings)
      .where(lte(tbRecordings.expiresAtEpochMs, safeNow))
      .returning({ recordingId: tbRecordings.recordingId });
    const purgedClientResults = await tx
      .delete(tbClientResults)
      .where(lte(tbClientResults.expiresAtEpochMs, safeNow))
      .returning({ importId: tbClientResults.importId });

    return {
      purgedRunsCount: purgedRuns.length,
      purgedArtifactsCount,
      purgedSuiteRunsCount: purgedSuiteRuns.length,
      purgedGateResultsCount: purgedGateResults.length,
      purgedAttestationsCount: purgedAttestations.length,
      purgedAuditEntriesCount: purgedAudit.length,
      purgedRecordingsCount: purgedRecordings.length,
      purgedClientResultsCount: purgedClientResults.length,
      executedAtEpochMs: safeNow,
    };
  });
}

function resolvePool(options: PgTestbenchStoreOptions): {
  readonly pool: Pool;
  readonly ownsPool: boolean;
} {
  if (options.pool !== undefined) {
    return { pool: options.pool, ownsPool: false };
  }
  const connectionString = options.connectionString?.trim();
  if (!connectionString) {
    throw new Error("TESTBENCH_DATABASE_REQUIRED: PostgreSQL connectionString is required");
  }
  const poolConfig: PoolConfig = {
    connectionString,
    max: options.maxConnections ?? 10,
    idleTimeoutMillis: options.idleTimeoutMs ?? 30_000,
    connectionTimeoutMillis: options.connectionTimeoutMs ?? 5_000,
  };
  return { pool: new Pool(poolConfig), ownsPool: true };
}

/**
 * PostgreSQL + Drizzle ORM implementation of TestbenchStorePorts (`testbench` schema).
 * Connects strictly to an already-migrated schema; NEVER executes DDL during app boot.
 */
export function createPgTestbenchStore(options: PgTestbenchStoreOptions): PgTestbenchStore {
  const { pool, ownsPool } = resolvePool(options);
  const db = drizzle(pool, { schema: testbenchSchema });
  const nowFn = options.nowMs ?? Date.now;

  return {
    storeMode: "pg",
    ...createRunRepos(db, nowFn),
    ...createSuiteAndGateRepos(db),
    ...createOpsRepos(db),
    ...createGovernanceRepos(db),
    ...createBudgetAndSampleRepos(db, nowFn),
    purgeExpired(nowEpochMs = nowFn()) {
      return executePgPurgeExpired(db, nowEpochMs);
    },
    async close() {
      if (ownsPool) {
        await pool.end();
      }
    },
  };
}
