import type {
  AbExperimentItem,
  AdminAuditLogEntry,
  AdminRole,
  AiGuardMetricsResponse,
  ApprovalStatus,
  AuditActionKind,
  ChangeRequestItem,
  ChangeRequestKind,
  ErasureJobStatus,
  ErasureTrackingJobItem,
  IngestionHealthResponse,
  LlmPipelineStage,
  OperationsOverviewResponse,
  ProductBehaviorInsightsResponse,
  ProviderAndCacheStatusResponse,
  ProviderRateCard,
  RegionCode,
  RuntimeParamSnapshotMeta,
  RuntimeParams,
  SanitizedAccountSupportView,
  SloSummaryResponse,
  StaticSamplePostItem,
  SubscriptionTier,
  UpsertRateCardRequest,
} from "../domain/contracts.ts";

export interface DailyComputeRollupRow {
  stat_date: string;
  region_code: RegionCode;
  subscription_tier: SubscriptionTier;
  llm_stage: LlmPipelineStage;
  tts_provider_name: string;
  input_tokens_total: number;
  output_tokens_total: number;
  tts_primary_chars_total: number;
  tts_hedged_extra_chars_total: number;
  synthesized_standard_sec_total: number;
  public_cache_saved_sec_total: number;
}

export interface DailyGrowthRollupRow {
  stat_date: string;
  region_code: RegionCode;
  new_registered_accounts: number;
  dau_devices: number;
  active_free_accounts: number;
  active_plus_accounts: number;
  active_pro_accounts: number;
  free_to_paid_conversions: number;
  quota_402_blocks: number;
  quota_handover_events: number;
  post_exhaustion_upgrades_24h: number;
  net_subscription_revenue: number;
}

export interface CreateChangeRequestInput {
  regionCode: RegionCode;
  requestKind: ChangeRequestKind;
  proposedByAdminId: string;
  proposedByRole: AdminRole;
  beforePayload: Record<string, unknown>;
  afterPayload: Record<string, unknown>;
  schemaCheckPassed: boolean;
  goldenGatePassed: boolean;
  ticketRefId: string | null;
  createdAtEpochMs: number;
}

export interface ReviewChangeRequestInput {
  regionCode: RegionCode;
  requestId: string;
  approverAdminId: string;
  approverRole: AdminRole;
  sourceIpMasked: string;
  reviewComment: string;
  reviewedAtEpochMs: number;
}

export interface AppendAuditLogInput {
  regionCode: RegionCode;
  occurredAtEpochMs: number;
  actorAdminId: string;
  actorRole: AdminRole;
  sourceIpMasked: string;
  actionKind: AuditActionKind;
  targetResourceId: string;
  approverAdminId?: string | null;
  beforeSnapshotJson?: string | null;
  afterSnapshotJson?: string | null;
}

export interface RawExceptionLogSource {
  event_id: string;
  occurred_at_epoch_ms: number;
  region_code: RegionCode;
  service_name: "backend-bff" | "backend-orchestrator";
  service_version: string;
  ephemeral_task_id: string;
  error_code: string;
  status_code: number;
  elapsed_ms: number;
  stack_frames: ReadonlyArray<{
    module_file: string;
    line_number: number;
    symbol_name: string;
    [extraKey: string]: unknown;
  }>;
  [dirtyField: string]: unknown;
}

export interface ExceptionLogFilter {
  serviceName?: "backend-bff" | "backend-orchestrator" | undefined;
  errorCode?: string | undefined;
  ephemeralTaskId?: string | undefined;
  startEpochMs: number;
  endEpochMs: number;
}

export interface ExactAccountLookupFilter {
  exactMaskedAccountId?: string | undefined;
  storeTransactionId?: string | undefined;
}

export interface ActiveRuntimeParamsView {
  activeVersionSeq: number;
  activeParams: RuntimeParams;
  history: RuntimeParamSnapshotMeta[];
}

export interface GovernanceStorePort {
  getActiveRuntimeParamsView(regionCode: RegionCode): ActiveRuntimeParamsView;
  listAbExperiments(regionCode: RegionCode): AbExperimentItem[];
  getRunningLayerTrafficPct(regionCode: RegionCode, layerKey: string): number;

  listChangeRequests(
    regionCode: RegionCode,
    approvalStatus?: ApprovalStatus | undefined,
  ): ChangeRequestItem[];
  getChangeRequestById(regionCode: RegionCode, requestId: string): ChangeRequestItem | null;
  createChangeRequest(input: CreateChangeRequestInput): ChangeRequestItem;
  approveChangeRequest(input: ReviewChangeRequestInput): ChangeRequestItem;
  rejectChangeRequest(input: ReviewChangeRequestInput): ChangeRequestItem;

  listRateCards(regionCode: RegionCode): ProviderRateCard[];
  upsertRateCard(
    regionCode: RegionCode,
    payload: UpsertRateCardRequest,
    updatedByAdminId: string,
    effectiveFromEpochMs: number,
  ): ProviderRateCard;

  listComputeRollups(
    regionCode: RegionCode,
    startDate: string,
    endDate: string,
  ): DailyComputeRollupRow[];
  listGrowthRollups(
    regionCode: RegionCode,
    startDate: string,
    endDate: string,
  ): DailyGrowthRollupRow[];
  listStaticSamplePosts(regionCode: RegionCode): StaticSamplePostItem[];

  listErasureJobs(
    regionCode: RegionCode,
    nowEpochMs: number,
    warnWindowMin: number,
    jobStatusFilter?: ErasureJobStatus | undefined,
  ): ErasureTrackingJobItem[];
  retryErasureJob(
    regionCode: RegionCode,
    jobId: string,
    nowEpochMs: number,
    warnWindowMin: number,
  ): ErasureTrackingJobItem | null;

  appendAuditLog(input: AppendAuditLogInput): AdminAuditLogEntry;
  listAuditLogs(regionCode: RegionCode, limit: number): AdminAuditLogEntry[];
}

export interface RegionalTelemetryPort {
  getSloSummary(regionCode: RegionCode, windowMin: number): SloSummaryResponse;
  getAiGuardMetrics(regionCode: RegionCode, windowMin: number): AiGuardMetricsResponse;
  getIngestionHealth(regionCode: RegionCode, windowMin: number): IngestionHealthResponse;
  getProviderAndCacheStatus(
    regionCode: RegionCode,
    targetHitRatePct: number,
  ): ProviderAndCacheStatusResponse;
  applyEmergencyCircuitBreak(
    regionCode: RegionCode,
    actionTarget: "PRIMARY_TTS_CIRCUIT_OPEN" | "CLOUD_FULL_DEGRADE_MODE",
    enableFlag: boolean,
  ): void;
  purgePublicCacheSegment(
    regionCode: RegionCode,
    contentSha256: string,
    reasonCode: "LOUDNESS_OUT_OF_SPEC" | "CORRUPTED_FRAME" | "COMPLIANCE_TAKEDOWN",
  ): void;
  getProductBehaviorInsights(
    regionCode: RegionCode,
    startDate: string,
    endDate: string,
    targetCompletionRatePct: number,
  ): ProductBehaviorInsightsResponse;
  queryRawExceptionLogs(
    regionCode: RegionCode,
    filter: ExceptionLogFilter,
  ): RawExceptionLogSource[];
  lookupSanitizedAccount(
    regionCode: RegionCode,
    credential: ExactAccountLookupFilter,
  ): SanitizedAccountSupportView | null;
  creditAccountCompensation(
    regionCode: RegionCode,
    maskedAccountId: string,
    deltaStandardSec: number,
    occurredAtEpochMs: number,
  ): boolean;
}

export interface GoldenGateEvaluationResult {
  passed: boolean;
  failedCases: string[];
  reason: string | null;
}

export interface GoldenEvalGatePort {
  evaluateCandidateParams(
    regionCode: RegionCode,
    candidateParams: RuntimeParams,
  ): GoldenGateEvaluationResult;
}

export interface LiveOperationsDataProvider {
  getOperationsOverview(
    regionCode: RegionCode,
    startDate: string,
    endDate: string,
    activeSseStreams: number,
  ): OperationsOverviewResponse;
  listComputeRollups(
    regionCode: RegionCode,
    startDate: string,
    endDate: string,
  ): DailyComputeRollupRow[];
  listStaticSamplePosts(regionCode: RegionCode): StaticSamplePostItem[];
  listErasureJobs(
    regionCode: RegionCode,
    nowEpochMs: number,
    warnWindowMin: number,
    jobStatusFilter?: ErasureJobStatus | undefined,
  ): ErasureTrackingJobItem[];
  syncApprovedRuntimeParams?(regionCode: RegionCode, params: RuntimeParams): void;
}
