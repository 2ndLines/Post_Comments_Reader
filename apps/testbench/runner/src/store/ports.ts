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
  TestbenchGateId,
  TestbenchGateResultRecord,
  TestbenchRunArtifactRecord,
  TestbenchRunRecord,
  TestbenchRunStepRecord,
  TestbenchSuiteRunRecord,
  TestbenchVendorCallRecord,
  ThresholdRecord,
  WaiverRecord,
} from "@pcr/contracts";

export interface RetentionCleanupReport {
  readonly purgedRunsCount: number;
  readonly purgedArtifactsCount: number;
  readonly purgedSuiteRunsCount: number;
  readonly purgedGateResultsCount: number;
  readonly purgedAttestationsCount: number;
  readonly purgedAuditEntriesCount: number;
  readonly purgedRecordingsCount: number;
  readonly purgedClientResultsCount: number;
  readonly executedAtEpochMs: number;
}

export interface RunRepository {
  create(record: TestbenchRunRecord): Promise<TestbenchRunRecord>;
  getById(runId: string): Promise<TestbenchRunRecord | null>;
  list(filter?: {
    readonly regionCode?: RegionCode;
    readonly limit?: number;
  }): Promise<readonly TestbenchRunRecord[]>;
}

export interface RunStepRepository {
  append(step: TestbenchRunStepRecord): Promise<TestbenchRunStepRecord>;
  listByRunId(runId: string): Promise<readonly TestbenchRunStepRecord[]>;
  getByRunAndStep(runId: string, stepName: string): Promise<TestbenchRunStepRecord | null>;
}

export interface RunArtifactRepository {
  put(artifact: TestbenchRunArtifactRecord): Promise<TestbenchRunArtifactRecord>;
  getByRunAndKey(runId: string, artifactKey: string): Promise<TestbenchRunArtifactRecord | null>;
  listByRunId(runId: string): Promise<readonly TestbenchRunArtifactRecord[]>;
  listExpiredObjectKeys?(nowEpochMs?: number): Promise<readonly string[]>;
}

export interface SuiteRunRepository {
  create(record: TestbenchSuiteRunRecord): Promise<TestbenchSuiteRunRecord>;
  getById(suiteRunId: string): Promise<TestbenchSuiteRunRecord | null>;
  list(filter?: {
    readonly regionCode?: RegionCode;
    readonly limit?: number;
  }): Promise<readonly TestbenchSuiteRunRecord[]>;
  update(
    suiteRunId: string,
    patch: Partial<TestbenchSuiteRunRecord>,
  ): Promise<TestbenchSuiteRunRecord | null>;
}

export interface GateResultRepository {
  appendMany(records: readonly TestbenchGateResultRecord[]): Promise<void>;
  listBySuiteRunId(suiteRunId: string): Promise<readonly TestbenchGateResultRecord[]>;
  listByRegion(regionCode: RegionCode): Promise<readonly TestbenchGateResultRecord[]>;
}

export interface VendorCallRepository {
  append(record: TestbenchVendorCallRecord): Promise<TestbenchVendorCallRecord>;
  listByRunId(runId: string): Promise<readonly TestbenchVendorCallRecord[]>;
}

export interface FailureRepository {
  create(record: FailureRecord): Promise<FailureRecord>;
  getById(failureId: string): Promise<FailureRecord | null>;
  list(filter?: {
    readonly regionCode?: RegionCode;
    readonly gateId?: TestbenchGateId;
  }): Promise<readonly FailureRecord[]>;
  update(failureId: string, patch: Partial<FailureRecord>): Promise<FailureRecord | null>;
}

export interface WaiverRepository {
  create(record: WaiverRecord): Promise<WaiverRecord>;
  getById(waiverId: string): Promise<WaiverRecord | null>;
  list(filter?: { readonly regionCode?: RegionCode }): Promise<readonly WaiverRecord[]>;
  update(waiverId: string, patch: Partial<WaiverRecord>): Promise<WaiverRecord | null>;
}

export interface BaselineRepository {
  upsert(record: BaselineRecord): Promise<BaselineRecord>;
  getActiveByRegion(regionCode: RegionCode): Promise<BaselineRecord | null>;
  list(regionCode?: RegionCode): Promise<readonly BaselineRecord[]>;
}

export interface RecordingRepository {
  upsert(record: RecordingRecord): Promise<RecordingRecord>;
  getById(recordingId: string): Promise<RecordingRecord | null>;
  list(regionCode?: RegionCode): Promise<readonly RecordingRecord[]>;
}

export interface ReviewTaskRepository {
  create(record: ReviewTaskRecord): Promise<ReviewTaskRecord>;
  getById(taskId: string): Promise<ReviewTaskRecord | null>;
  list(regionCode?: RegionCode): Promise<readonly ReviewTaskRecord[]>;
  update(taskId: string, patch: Partial<ReviewTaskRecord>): Promise<ReviewTaskRecord | null>;
}

export interface ReviewScoreRepository {
  append(record: ReviewScoreRecord): Promise<ReviewScoreRecord>;
  listByTaskId(taskId: string): Promise<readonly ReviewScoreRecord[]>;
}

export interface ThresholdRepository {
  upsert(record: ThresholdRecord): Promise<ThresholdRecord>;
  getById(thresholdId: string): Promise<ThresholdRecord | null>;
  list(regionCode?: RegionCode): Promise<readonly ThresholdRecord[]>;
}

export interface TbAuditRepository {
  append(entry: TestbenchAuditEntry): Promise<TestbenchAuditEntry>;
  list(filter?: {
    readonly regionCode?: RegionCode;
    readonly limit?: number;
  }): Promise<readonly TestbenchAuditEntry[]>;
}

export interface ClientResultsRepository {
  append(record: ClientResultsRecord): Promise<ClientResultsRecord>;
  getLatestByRegion(regionCode: RegionCode): Promise<ClientResultsRecord | null>;
  list(regionCode?: RegionCode): Promise<readonly ClientResultsRecord[]>;
}

export interface AttestationRepository {
  save(record: SignedGateAttestationV1Record): Promise<SignedGateAttestationV1Record>;
  getById(attestationId: string): Promise<SignedGateAttestationV1Record | null>;
  query(filter?: {
    readonly commit?: string;
    readonly build?: string;
    readonly config?: string;
    readonly regionCode?: RegionCode;
  }): Promise<readonly SignedGateAttestationV1Record[]>;
}

export interface BudgetLedgerRepository {
  append(entry: BudgetLedgerEntry): Promise<BudgetLedgerEntry>;
  list(regionCode?: RegionCode): Promise<readonly BudgetLedgerEntry[]>;
}

export interface BudgetOverrideRepository {
  create(record: BudgetOverrideRecord): Promise<BudgetOverrideRecord>;
  listActive(regionCode: RegionCode, nowEpochMs?: number): Promise<readonly BudgetOverrideRecord[]>;
  list(regionCode?: RegionCode): Promise<readonly BudgetOverrideRecord[]>;
}

export interface SamplePackRepository {
  save(record: SamplePackRecord): Promise<SamplePackRecord>;
  getById(packId: string): Promise<SamplePackRecord | null>;
  list(regionCode?: RegionCode): Promise<readonly SamplePackRecord[]>;
}

export interface ReconciliationRepository {
  append(report: ReconciliationReport): Promise<ReconciliationReport>;
  list(regionCode?: RegionCode): Promise<readonly ReconciliationReport[]>;
}

export interface QualEfficiencyRepository {
  append(record: QualEfficiencyRecord): Promise<QualEfficiencyRecord>;
  list(regionCode?: RegionCode): Promise<readonly QualEfficiencyRecord[]>;
}

export interface TestbenchStorePorts {
  readonly runs: RunRepository;
  readonly run_steps: RunStepRepository;
  readonly run_artifacts: RunArtifactRepository;
  readonly suite_runs: SuiteRunRepository;
  readonly gate_results: GateResultRepository;
  readonly vendor_calls: VendorCallRepository;
  readonly failures: FailureRepository;
  readonly waivers: WaiverRepository;
  readonly baselines: BaselineRepository;
  readonly recordings: RecordingRepository;
  readonly review_tasks: ReviewTaskRepository;
  readonly review_scores: ReviewScoreRepository;
  readonly thresholds: ThresholdRepository;
  readonly tb_audit: TbAuditRepository;
  readonly client_results: ClientResultsRepository;
  readonly attestations: AttestationRepository;
  readonly budget_ledger: BudgetLedgerRepository;
  readonly budget_overrides: BudgetOverrideRepository;
  readonly sample_packs: SamplePackRepository;
  readonly reconciliations: ReconciliationRepository;
  readonly qual_efficiency: QualEfficiencyRepository;
  purgeExpired(nowEpochMs?: number): Promise<RetentionCleanupReport>;
  close?(): Promise<void>;
}
