import { ADMIN_ERROR_CODE_LABELS, COMPENSATION_REASON_LABELS } from "./copy-dict";
import {
  DEFAULT_GOVERNANCE_THRESHOLDS,
  DEFAULT_RUNTIME_PARAMS,
  cloneRuntimeParams,
  evaluateGoldenEvalPreview,
  isValidSha256Hex,
  validateRuntimeParams,
} from "./invariants";
import { canApproveChangeRequest, canViewFinancialMetrics } from "./rbac-nav";
import type {
  AbExperimentItem,
  AccountLookupRequest,
  ActionAckResponse,
  AdminAuditLogEntry,
  AdminBearerTokenPayload,
  AdminErrorCode,
  AdminRole,
  AdminSessionProfile,
  AiGuardMetricsResponse,
  ApprovalStatus,
  AuditActionKind,
  ChangeRequestItem,
  ChangeRequestKind,
  ComputeCostReportResponse,
  EmergencyCircuitBreakRequest,
  ErasureJobStatus,
  ErasureTrackingJobItem,
  IngestionHealthResponse,
  OperationsOverviewResponse,
  ProductBehaviorInsightsResponse,
  ProviderAndCacheStatusResponse,
  ProviderRateCard,
  PublicCachePurgeRequest,
  RegionCode,
  RuntimeParamSnapshotMeta,
  RuntimeParams,
  RuntimeParamsResponse,
  SanitizedAccountSupportView,
  SanitizedExceptionLogExport,
  SanitizedExceptionRecord,
  SanitizedLogExportRequest,
  SanitizedLogSearchQuery,
  SloSummaryResponse,
  StaticSamplePostItem,
  SubmitChangeRequestPayload,
  UpsertRateCardRequest,
} from "./types";

export class StoreServiceError extends Error {
  readonly statusCode: number;
  readonly errorCode: AdminErrorCode;
  readonly traceId: string;

  constructor(statusCode: number, errorCode: AdminErrorCode, customMessage?: string) {
    const fallbackMsg = ADMIN_ERROR_CODE_LABELS[errorCode];
    super(customMessage ?? fallbackMsg);
    this.name = "StoreServiceError";
    this.statusCode = statusCode;
    this.errorCode = errorCode;
    this.traceId = `trc_${Date.now().toString(36)}`;
  }
}

interface DemoAccountEntry {
  view: SanitizedAccountSupportView;
  storeTransactionId: string;
}

interface RegionalMutableState {
  readonly regionCode: RegionCode;
  activeVersionSeq: number;
  activeParams: RuntimeParams;
  paramHistory: RuntimeParamSnapshotMeta[];
  cloudDegradeActive: boolean;
  primaryCircuitOpen: boolean;
  lufsBacklogCount: number;
  rateCards: ProviderRateCard[];
  samplePosts: StaticSamplePostItem[];
  experiments: AbExperimentItem[];
  changeRequests: ChangeRequestItem[];
  erasureJobs: ErasureTrackingJobItem[];
  sanitizedLogs: SanitizedExceptionRecord[];
  accounts: DemoAccountEntry[];
  auditLogs: AdminAuditLogEntry[];
  nextSequence: number;
}

const INITIATOR_ROLES_BY_KIND: Readonly<Record<ChangeRequestKind, readonly AdminRole[]>> = {
  RUNTIME_PARAMS: ["DEVOPS", "PM", "OPERATIONS"],
  PROVIDER_ROUTING: ["DEVOPS"],
  CLOUD_DEGRADE_SWITCH: ["DEVOPS"],
  STATIC_SAMPLE_POST: ["PM", "OPERATIONS"],
  AB_EXPERIMENT: ["PM", "DEVOPS"],
  QUOTA_COMPENSATION: ["SUPPORT"],
};

function hasExactKeys(
  obj: Readonly<Record<string, unknown>>,
  requiredKeys: readonly string[],
  optionalKeys: readonly string[] = [],
): boolean {
  const allowed = new Set([...requiredKeys, ...optionalKeys]);
  for (const key of Object.keys(obj)) {
    if (!allowed.has(key)) return false;
  }
  for (const reqKey of requiredKeys) {
    if (!(reqKey in obj) || obj[reqKey] === undefined) return false;
  }
  return true;
}

function toPlainObject(input: RuntimeParams | Record<string, unknown>): Record<string, unknown> {
  const parsed: unknown = JSON.parse(JSON.stringify(input));
  if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(parsed)) {
      out[k] = v;
    }
    return out;
  }
  return {};
}

function tryParseGroupNumbers(rawGroup: unknown, targetObj: object): boolean {
  if (typeof rawGroup !== "object" || rawGroup === null || Array.isArray(rawGroup)) {
    return false;
  }
  const expectedKeys = Object.keys(targetObj);
  if (!hasExactKeys(rawGroup as Record<string, unknown>, expectedKeys)) {
    return false;
  }
  for (const key of expectedKeys) {
    const candidate = (rawGroup as Record<string, unknown>)[key];
    if (typeof candidate !== "number") {
      return false;
    }
    (targetObj as Record<string, number>)[key] = candidate;
  }
  return true;
}

function tryParseRuntimeParams(payload: Record<string, unknown>): RuntimeParams | null {
  const groups = [
    "selection",
    "ingestion",
    "reranker",
    "synthesis",
    "client_limits",
    "commercial",
  ] as const;
  if (!hasExactKeys(payload, groups)) {
    return null;
  }
  const base = cloneRuntimeParams(DEFAULT_RUNTIME_PARAMS);
  for (const g of groups) {
    if (!tryParseGroupNumbers(payload[g], base[g])) {
      return null;
    }
  }
  return base;
}

function buildInitialAccounts(regionCode: RegionCode, anchorMs: number): DemoAccountEntry[] {
  const thirtyDaysMs = 30 * 86_400_000;
  if (regionCode === "CN-Region") {
    return [
      {
        storeTransactionId: "txn_apple_cn_90001",
        view: {
          masked_account_id: "acc_cn_masked_8801",
          home_region: "CN-Region",
          subscription_tier: "PLUS",
          subscription_expires_epoch_ms: anchorMs + thirtyDaysMs,
          remaining_monthly_standard_sec: 24_600,
          daily_fup_used_count: 14,
          daily_fup_limit_count: 60,
          recent_ledger_events: [
            {
              occurred_at_epoch_ms: anchorMs - 3_600_000,
              delta_standard_sec: -185,
              event_code: "STREAM_SEGMENT_DEBIT",
              cache_hit_exempt: false,
            },
            {
              occurred_at_epoch_ms: anchorMs - 7_200_000,
              delta_standard_sec: 0,
              event_code: "CACHE_REPLAY_EXEMPT",
              cache_hit_exempt: true,
            },
          ],
        },
      },
      {
        storeTransactionId: "txn_apple_cn_90002",
        view: {
          masked_account_id: "acc_cn_masked_8802",
          home_region: "CN-Region",
          subscription_tier: "FREE",
          subscription_expires_epoch_ms: null,
          remaining_monthly_standard_sec: 0,
          daily_fup_used_count: 8,
          daily_fup_limit_count: 60,
          recent_ledger_events: [
            {
              occurred_at_epoch_ms: anchorMs - 1_800_000,
              delta_standard_sec: -120,
              event_code: "QUOTA_EXHAUSTED_HANDOVER",
              cache_hit_exempt: false,
            },
          ],
        },
      },
    ];
  }
  return [
    {
      storeTransactionId: "txn_stripe_gl_80001",
      view: {
        masked_account_id: "acc_gl_masked_7701",
        home_region: "Global-Region",
        subscription_tier: "PRO",
        subscription_expires_epoch_ms: anchorMs + thirtyDaysMs,
        remaining_monthly_standard_sec: 118_400,
        daily_fup_used_count: 21,
        daily_fup_limit_count: 60,
        recent_ledger_events: [
          {
            occurred_at_epoch_ms: anchorMs - 2_400_000,
            delta_standard_sec: -310,
            event_code: "STREAM_SEGMENT_DEBIT",
            cache_hit_exempt: false,
          },
        ],
      },
    },
  ];
}

function buildInitialState(regionCode: RegionCode): RegionalMutableState {
  const anchorMs = Date.now();
  const isCn = regionCode === "CN-Region";
  const prefix = isCn ? "cn" : "gl";
  const primaryTts = isCn ? "aliyun-cosyvoice-v2" : "azure-neural-hd";
  const backupTts = isCn ? "volcengine-tts-pro" : "elevenlabs-turbo-v2_5";
  const targetAcc = isCn ? "acc_cn_masked_8801" : "acc_gl_masked_7701";

  const tweakedAfter = cloneRuntimeParams(DEFAULT_RUNTIME_PARAMS);
  tweakedAfter.selection.n_brief = 4;

  const initialRequests: ChangeRequestItem[] = [
    {
      request_id: `cr_${prefix}_pending_003`,
      region_code: regionCode,
      request_kind: "RUNTIME_PARAMS",
      approval_status: "PENDING_APPROVAL",
      proposed_by_admin_id: "adm_pm_zhou",
      proposed_by_role: "PM",
      before_payload: toPlainObject(DEFAULT_RUNTIME_PARAMS),
      after_payload: toPlainObject(tweakedAfter),
      schema_check_passed: true,
      golden_gate_passed: true,
      ticket_ref_id: "PRD-2026-412",
      approved_by_admin_id: null,
      review_comment: null,
      created_at_epoch_ms: anchorMs - 7_200_000,
      reviewed_at_epoch_ms: null,
    },
    {
      request_id: `cr_${prefix}_pending_004`,
      region_code: regionCode,
      request_kind: "QUOTA_COMPENSATION",
      approval_status: "PENDING_APPROVAL",
      proposed_by_admin_id: "adm_sup_wang",
      proposed_by_role: "SUPPORT",
      before_payload: { masked_account_id: targetAcc },
      after_payload: {
        masked_account_id: targetAcc,
        compensation_standard_sec: 600,
        reason: "SYSTEM_FAULT_DEDUCTION",
      },
      schema_check_passed: true,
      golden_gate_passed: false,
      ticket_ref_id: `TCK-${prefix.toUpperCase()}-2048`,
      approved_by_admin_id: null,
      review_comment: null,
      created_at_epoch_ms: anchorMs - 3_600_000,
      reviewed_at_epoch_ms: null,
    },
    {
      request_id: `cr_${prefix}_1001`,
      region_code: regionCode,
      request_kind: "PROVIDER_ROUTING",
      approval_status: "PENDING_APPROVAL",
      proposed_by_admin_id: "adm_devops_lin",
      proposed_by_role: "DEVOPS",
      before_payload: {},
      after_payload: {
        primary_provider_name: primaryTts,
        backup_provider_name: backupTts,
        primary_weight_pct: 70,
      },
      schema_check_passed: true,
      golden_gate_passed: false,
      ticket_ref_id: "OPS-2026-089",
      approved_by_admin_id: null,
      review_comment: null,
      created_at_epoch_ms: anchorMs - 5_400_000,
      reviewed_at_epoch_ms: null,
    },
    {
      request_id: `cr_${prefix}_approved_001`,
      region_code: regionCode,
      request_kind: "RUNTIME_PARAMS",
      approval_status: "APPROVED",
      proposed_by_admin_id: "adm_devops_lin",
      proposed_by_role: "DEVOPS",
      before_payload: { "synthesis.t_hedge_ms": 700 },
      after_payload: { "synthesis.t_hedge_ms": 650 },
      schema_check_passed: true,
      golden_gate_passed: true,
      ticket_ref_id: "OPS-2026-051",
      approved_by_admin_id: "adm_sec_zhao",
      review_comment: "已核验黄金评测集首包延迟与成本影响，准予生效",
      created_at_epoch_ms: anchorMs - 86_400_000,
      reviewed_at_epoch_ms: anchorMs - 82_800_000,
    },
  ];

  return {
    regionCode,
    activeVersionSeq: 2,
    activeParams: cloneRuntimeParams(DEFAULT_RUNTIME_PARAMS),
    paramHistory: [
      {
        snapshot_id: `snap_${prefix}_v2`,
        version_seq: 2,
        params_sha256: "4f8b2d1c9a0e7f6d5c4b3a291807f6e5d4c3b2a1908f7e6d5c4b3a291807f6e5",
        source_request_id: `cr_${prefix}_approved_001`,
        activated_at_epoch_ms: anchorMs - 82_800_000,
      },
      {
        snapshot_id: `snap_${prefix}_v1`,
        version_seq: 1,
        params_sha256: "9c1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d",
        source_request_id: "bootstrap_seed",
        activated_at_epoch_ms: anchorMs - 259_200_000,
      },
    ],
    cloudDegradeActive: false,
    primaryCircuitOpen: false,
    lufsBacklogCount: 14,
    rateCards: [
      {
        rate_card_id: `rc_${prefix}_llm_01`,
        provider_kind: "LLM",
        provider_name: isCn ? "qwen-plus-structured" : "gemini-2.5-flash",
        currency_code: "USD",
        input_per_1k_tokens_cost: isCn ? 0.0012 : 0.0015,
        output_per_1k_tokens_cost: isCn ? 0.0036 : 0.0045,
        synth_per_10k_chars_cost: 0,
        effective_from_epoch_ms: anchorMs - 604_800_000,
      },
      {
        rate_card_id: `rc_${prefix}_tts_primary`,
        provider_kind: "TTS",
        provider_name: primaryTts,
        currency_code: "USD",
        input_per_1k_tokens_cost: 0,
        output_per_1k_tokens_cost: 0,
        synth_per_10k_chars_cost: isCn ? 0.18 : 0.24,
        effective_from_epoch_ms: anchorMs - 604_800_000,
      },
    ],
    samplePosts: [
      {
        sample_id: isCn ? "smp_cn_espresso_01" : "smp_gl_sqlite_wal_01",
        title: isCn
          ? "半自动意式咖啡机七年维护指南与避坑讨论"
          : "Single-Process SQLite WAL Architecture Deep Dive",
        language_code: isCn ? "zh-CN" : "en-US",
        manifest_url: `https://static-${prefix}.reader.internal/samples/${isCn ? "smp_cn_espresso_01" : "smp_gl_sqlite_wal_01"}/manifest.json`,
        package_sha256: "a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90",
        package_size_bytes: 2_458_624,
        is_published: true,
        completion_rate_pct: 75.0,
        signup_conversion_pct: 16.2,
      },
    ],
    experiments: [
      {
        experiment_id: `exp_${prefix}_rerank_01`,
        experiment_name: "重排信息密度权重提升实验 v1",
        experiment_status: "RUNNING",
        layer_key: "reranker_weights",
        traffic_allocation_pct: 20,
        control_completion_rate_pct: 68.2,
        treatment_completion_rate_pct: 71.9,
        control_ttfa_p95_ms: 1180,
        treatment_ttfa_p95_ms: 1195,
      },
    ],
    changeRequests: initialRequests,
    erasureJobs: [
      {
        job_id: `ers_${prefix}_risk_03`,
        masked_account_ref: `acc_${prefix}_sla_risk_303`,
        job_status: "SLA_BREACH_RISK",
        ledger_erased: true,
        sessions_erased: true,
        private_keys_shredded: false,
        client_wipe_dispatched: false,
        requested_at_epoch_ms: anchorMs - 23 * 3_600_000,
        sla_deadline_epoch_ms: anchorMs + 3_600_000,
        elapsed_min: 1380,
        completed_at_epoch_ms: null,
      },
      {
        job_id: `ers_${prefix}_prog_02`,
        masked_account_ref: `acc_${prefix}_erasing_202`,
        job_status: "IN_PROGRESS",
        ledger_erased: true,
        sessions_erased: true,
        private_keys_shredded: false,
        client_wipe_dispatched: false,
        requested_at_epoch_ms: anchorMs - 2 * 3_600_000,
        sla_deadline_epoch_ms: anchorMs + 22 * 3_600_000,
        elapsed_min: 120,
        completed_at_epoch_ms: null,
      },
      {
        job_id: `ers_${prefix}_done_01`,
        masked_account_ref: `acc_${prefix}_erased_101`,
        job_status: "COMPLETED",
        ledger_erased: true,
        sessions_erased: true,
        private_keys_shredded: true,
        client_wipe_dispatched: true,
        requested_at_epoch_ms: anchorMs - 10 * 3_600_000,
        sla_deadline_epoch_ms: anchorMs + 14 * 3_600_000,
        elapsed_min: 40,
        completed_at_epoch_ms: anchorMs - 10 * 3_600_000 + 2_400_000,
      },
    ],
    sanitizedLogs: [
      {
        event_id: `evt_${prefix}_tts_timeout_0001`,
        occurred_at_epoch_ms: anchorMs - 600_000,
        region_code: regionCode,
        service_name: "backend-orchestrator",
        service_version: "2.6.0",
        ephemeral_task_id: `tsk_ephem_${prefix}_9901`,
        error_code: "TTS_PRIMARY_FIRST_BYTE_TIMEOUT",
        status_code: 504,
        elapsed_ms: 1018,
        stack_frames: [
          {
            module_file: "src/synthesis/hedged_tts_client.ts",
            line_number: 142,
            symbol_name: "HedgedTtsClient.synthesizeSegment",
          },
          {
            module_file: "src/pipeline/stream_coordinator.ts",
            line_number: 88,
            symbol_name: "StreamCoordinator.dispatchUtterance",
          },
        ],
      },
      {
        event_id: `evt_${prefix}_polarity_retry_0002`,
        occurred_at_epoch_ms: anchorMs - 300_000,
        region_code: regionCode,
        service_name: "backend-bff",
        service_version: "2.6.0",
        ephemeral_task_id: `tsk_ephem_${prefix}_9902`,
        error_code: "SANITY_POLARITY_GUARD_ABORT",
        status_code: 422,
        elapsed_ms: 640,
        stack_frames: [
          {
            module_file: "src/guards/polarity_verifier.ts",
            line_number: 57,
            symbol_name: "PolarityVerifier.verifyNumbersAndNegation",
          },
        ],
      },
    ],
    accounts: buildInitialAccounts(regionCode, anchorMs),
    auditLogs: [
      {
        audit_id: `aud_${prefix}_seed_001`,
        region_code: regionCode,
        occurred_at_epoch_ms: anchorMs - 82_800_000,
        actor_admin_id: "adm_sec_zhao",
        actor_role: "APPROVER",
        source_ip_masked: "10.24.0.x",
        action_kind: "CHANGE_REQUEST_APPROVE",
        target_resource_id: `cr_${prefix}_approved_001`,
        approver_admin_id: "adm_sec_zhao",
      },
    ],
    nextSequence: 2000,
  };
}

function validateQuotaCompProposal(afterObj: Record<string, unknown>): Record<string, unknown> {
  const rawSec = afterObj.compensation_standard_sec;
  if (typeof rawSec === "number" && rawSec > DEFAULT_GOVERNANCE_THRESHOLDS.q_comp_max_sec) {
    throw new StoreServiceError(422, "COMPENSATION_CAP_EXCEEDED");
  }
  const maskedId = afterObj.masked_account_id;
  const reason = afterObj.reason;
  const valid =
    hasExactKeys(afterObj, ["masked_account_id", "compensation_standard_sec", "reason"]) &&
    typeof maskedId === "string" &&
    maskedId.length >= 6 &&
    typeof rawSec === "number" &&
    Number.isInteger(rawSec) &&
    rawSec >= 1 &&
    typeof reason === "string" &&
    reason in COMPENSATION_REASON_LABELS;
  if (!valid) {
    throw new StoreServiceError(422, "SCHEMA_INVARIANT_VIOLATION");
  }
  return { masked_account_id: maskedId };
}

function validateProviderRoutingProposal(afterObj: Record<string, unknown>): void {
  const valid =
    hasExactKeys(afterObj, [
      "primary_provider_name",
      "backup_provider_name",
      "primary_weight_pct",
    ]) &&
    typeof afterObj.primary_provider_name === "string" &&
    afterObj.primary_provider_name.length >= 2 &&
    typeof afterObj.backup_provider_name === "string" &&
    afterObj.backup_provider_name.length >= 2 &&
    typeof afterObj.primary_weight_pct === "number" &&
    afterObj.primary_weight_pct >= 0 &&
    afterObj.primary_weight_pct <= 100;
  if (!valid) {
    throw new StoreServiceError(422, "SCHEMA_INVARIANT_VIOLATION");
  }
}

function validateStaticSampleProposal(afterObj: Record<string, unknown>): void {
  const valid =
    hasExactKeys(afterObj, [
      "sample_id",
      "title",
      "language_code",
      "manifest_url",
      "package_sha256",
      "package_size_bytes",
      "is_published",
    ]) &&
    typeof afterObj.sample_id === "string" &&
    afterObj.sample_id.length >= 3 &&
    typeof afterObj.title === "string" &&
    afterObj.title.length >= 2 &&
    typeof afterObj.language_code === "string" &&
    typeof afterObj.manifest_url === "string" &&
    afterObj.manifest_url.startsWith("https://") &&
    typeof afterObj.package_sha256 === "string" &&
    isValidSha256Hex(afterObj.package_sha256) &&
    typeof afterObj.package_size_bytes === "number" &&
    Number.isInteger(afterObj.package_size_bytes) &&
    afterObj.package_size_bytes >= 1 &&
    typeof afterObj.is_published === "boolean";
  if (!valid) {
    throw new StoreServiceError(422, "SCHEMA_INVARIANT_VIOLATION");
  }
}

function validateCloudDegradeProposal(afterObj: Record<string, unknown>): void {
  const valid =
    hasExactKeys(afterObj, ["cloud_degrade_active", "reason"]) &&
    typeof afterObj.cloud_degrade_active === "boolean" &&
    typeof afterObj.reason === "string" &&
    afterObj.reason.length >= 4;
  if (!valid) {
    throw new StoreServiceError(422, "SCHEMA_INVARIANT_VIOLATION");
  }
}

function validateAbExperimentProposalObj(
  state: RegionalMutableState,
  afterObj: Record<string, unknown>,
): Record<string, unknown> {
  if (
    !hasExactKeys(
      afterObj,
      ["experiment_name", "layer_key", "traffic_allocation_pct", "treatment_params"],
      ["control_params"],
    ) ||
    typeof afterObj.experiment_name !== "string" ||
    afterObj.experiment_name.length < 2 ||
    typeof afterObj.layer_key !== "string" ||
    afterObj.layer_key.length < 2 ||
    typeof afterObj.traffic_allocation_pct !== "number"
  ) {
    throw new StoreServiceError(422, "SCHEMA_INVARIANT_VIOLATION");
  }
  const alloc = afterObj.traffic_allocation_pct;
  const runningPct = state.experiments
    .filter((e) => e.experiment_status === "RUNNING" && e.layer_key === afterObj.layer_key)
    .reduce((acc, e) => acc + e.traffic_allocation_pct, 0);
  if (
    alloc <= 0 ||
    alloc > DEFAULT_GOVERNANCE_THRESHOLDS.alpha_exp_max ||
    runningPct + alloc > 100
  ) {
    throw new StoreServiceError(422, "SCHEMA_INVARIANT_VIOLATION");
  }
  assertValidExperimentParamPair(afterObj);
  return { active_control_params: toPlainObject(state.activeParams) };
}

function assertValidExperimentParamPair(afterObj: Record<string, unknown>): void {
  if (afterObj.control_params !== undefined) {
    const ctrl =
      typeof afterObj.control_params === "object" && afterObj.control_params !== null
        ? tryParseRuntimeParams(afterObj.control_params as Record<string, unknown>)
        : null;
    if (!ctrl || !validateRuntimeParams(ctrl).valid) {
      throw new StoreServiceError(422, "SCHEMA_INVARIANT_VIOLATION");
    }
  }
  const treat =
    typeof afterObj.treatment_params === "object" && afterObj.treatment_params !== null
      ? tryParseRuntimeParams(afterObj.treatment_params as Record<string, unknown>)
      : null;
  if (!treat || !validateRuntimeParams(treat).valid) {
    throw new StoreServiceError(422, "SCHEMA_INVARIANT_VIOLATION");
  }
  if (!evaluateGoldenEvalPreview(treat).passed) {
    throw new StoreServiceError(422, "GOLDEN_GATE_REJECTED");
  }
}

export class LocalIsomorphicAdminStore {
  private readonly buckets: Readonly<Record<RegionCode, RegionalMutableState>> = {
    "CN-Region": buildInitialState("CN-Region"),
    "Global-Region": buildInitialState("Global-Region"),
  };

  private authorize(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
    requiredRoles: readonly AdminRole[],
  ): RegionalMutableState {
    if (!claims.mfa_verified) {
      throw new StoreServiceError(401, "ADMIN_MFA_REQUIRED");
    }
    const idleTimeoutMs = DEFAULT_GOVERNANCE_THRESHOLDS.t_admin_idle_min * 60_000;
    if (Date.now() - claims.last_active_epoch_ms > idleTimeoutMs) {
      throw new StoreServiceError(401, "ADMIN_SESSION_IDLE_EXPIRED");
    }
    if (headerRegion !== claims.bound_region || claims.bound_region !== deploymentRegion) {
      throw new StoreServiceError(403, "ADMIN_REGION_MISMATCH");
    }
    const allowed = claims.roles.some((r) => requiredRoles.includes(r));
    if (!allowed) {
      throw new StoreServiceError(403, "ADMIN_RBAC_FORBIDDEN");
    }
    return this.buckets[deploymentRegion];
  }

  private appendAudit(
    state: RegionalMutableState,
    claims: AdminBearerTokenPayload,
    actionKind: AuditActionKind,
    targetResourceId: string,
    approverAdminId: string | null = null,
  ): string {
    state.nextSequence += 1;
    const prefix = state.regionCode === "CN-Region" ? "cn" : "gl";
    const auditId = `aud_${prefix}_${state.nextSequence}`;
    const primaryRole: AdminRole = claims.roles[0] ?? "DEVOPS";
    state.auditLogs.unshift({
      audit_id: auditId,
      region_code: state.regionCode,
      occurred_at_epoch_ms: Date.now(),
      actor_admin_id: claims.admin_id,
      actor_role: primaryRole,
      source_ip_masked: "127.0.0.x",
      action_kind: actionKind,
      target_resource_id: targetResourceId,
      approver_admin_id: approverAdminId,
    });
    return auditId;
  }

  getSessionMe(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
  ): AdminSessionProfile {
    this.authorize(deploymentRegion, headerRegion, claims, [
      "DEVOPS",
      "PM",
      "OPERATIONS",
      "SUPPORT",
      "APPROVER",
    ]);
    return {
      admin_id: claims.admin_id,
      display_name: claims.display_name,
      bound_region: claims.bound_region,
      roles: [...claims.roles],
      mfa_verified: claims.mfa_verified,
      idle_timeout_min: DEFAULT_GOVERNANCE_THRESHOLDS.t_admin_idle_min,
    };
  }

  getSloSummary(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
    windowMin: number,
  ): SloSummaryResponse {
    const state = this.authorize(deploymentRegion, headerRegion, claims, [
      "DEVOPS",
      "PM",
      "APPROVER",
    ]);
    const isCn = state.regionCode === "CN-Region";
    return {
      region_code: state.regionCode,
      window_min: windowMin,
      current_qps: isCn ? 48.6 : 62.4,
      active_sse_streams: isCn ? 312 : 428,
      ttfa_same_lang_cold_p95_ms: isCn ? 1180 : 1240,
      ttfa_cross_lang_cold_p95_ms: isCn ? 2310 : 2390,
      ttfa_cache_hit_p95_ms: isCn ? 185 : 192,
      audio_playback_stall_ratio: 0.0004,
      hedged_failover_switch_p95_ms: 34,
      p0_counters: {
        client_sha256_verify_fail_total: 0,
        private_cache_cross_access_total: 0,
        third_party_cookie_egress_total: 0,
        zdr_real_uid_leak_total: 0,
        adjacent_speaker_voice_collision_total: 0,
      },
    };
  }

  getAiGuardMetrics(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
    windowMin: number,
  ): AiGuardMetricsResponse {
    this.authorize(deploymentRegion, headerRegion, claims, ["DEVOPS", "PM", "APPROVER"]);
    return {
      window_min: windowMin,
      tier_1_share_pct: 84.5,
      tier_2_share_pct: 14.2,
      tier_3_share_pct: 1.3,
      tier_3_original_audio_block_rate: 1.0,
      hallucinated_unit_drop_rate: 0.0012,
      lineage_degraded_flatten_rate: 0.048,
      polarity_check_retry_rate: 0.014,
      polarity_check_block_rate: 0.0018,
      transition_template_fallback_rate: 0.0065,
      compliance_audit_abort_rate: 0.0009,
    };
  }

  getIngestionHealth(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
    windowMin: number,
  ): IngestionHealthResponse {
    this.authorize(deploymentRegion, headerRegion, claims, ["DEVOPS", "PM", "APPROVER"]);
    const domains =
      deploymentRegion === "CN-Region"
        ? [
            {
              source_domain: "zhihu.com",
              grab_success_rate: 0.986,
              timeout_rate: 0.008,
              lineage_degraded_rate: 0.032,
              anomaly_alert: false,
            },
            {
              source_domain: "v2ex.com",
              grab_success_rate: 0.992,
              timeout_rate: 0.004,
              lineage_degraded_rate: 0.019,
              anomaly_alert: false,
            },
            {
              source_domain: "sspai.com",
              grab_success_rate: 0.941,
              timeout_rate: 0.031,
              lineage_degraded_rate: 0.164,
              anomaly_alert: true,
            },
          ]
        : [
            {
              source_domain: "reddit.com",
              grab_success_rate: 0.989,
              timeout_rate: 0.006,
              lineage_degraded_rate: 0.027,
              anomaly_alert: false,
            },
            {
              source_domain: "news.ycombinator.com",
              grab_success_rate: 0.995,
              timeout_rate: 0.002,
              lineage_degraded_rate: 0.011,
              anomaly_alert: false,
            },
          ];
    return { window_min: windowMin, domains };
  }

  getProviderAndCacheStatus(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
  ): ProviderAndCacheStatusResponse {
    const state = this.authorize(deploymentRegion, headerRegion, claims, ["DEVOPS", "APPROVER"]);
    const isCn = state.regionCode === "CN-Region";
    return {
      cloud_degrade_active: state.cloudDegradeActive,
      tts_routes: [
        {
          provider_name: isCn ? "aliyun-cosyvoice-v2" : "azure-neural-hd",
          route_role: "PRIMARY",
          circuit_open: state.primaryCircuitOpen,
          first_byte_p95_ms: 410,
          error_rate: state.primaryCircuitOpen ? 0.18 : 0.003,
          hedge_trigger_rate: 0.042,
        },
        {
          provider_name: isCn ? "volcengine-tts-pro" : "elevenlabs-turbo-v2_5",
          route_role: "BACKUP_HEDGED",
          circuit_open: false,
          first_byte_p95_ms: 465,
          error_rate: 0.002,
          hedge_trigger_rate: 0.0,
        },
      ],
      public_cache: {
        hit_rate_pct: 54.8,
        target_hit_rate_pct: state.activeParams.synthesis.eta_pub_target_pct,
        storage_used_bytes: 18_790_481_920,
        lufs_archive_backlog_count: state.lufsBacklogCount,
      },
      private_cache: {
        active_encrypted_objects: 1290,
        ttl_destruction_compliance_pct: 100.0,
      },
    };
  }

  triggerEmergencyCircuitBreak(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
    payload: EmergencyCircuitBreakRequest,
  ): ActionAckResponse {
    const state = this.authorize(deploymentRegion, headerRegion, claims, ["DEVOPS"]);
    if (payload.action_target === "PRIMARY_TTS_CIRCUIT_OPEN") {
      state.primaryCircuitOpen = payload.enable_flag;
    } else {
      state.cloudDegradeActive = payload.enable_flag;
    }
    const auditId = this.appendAudit(
      state,
      claims,
      "EMERGENCY_TTS_CIRCUIT_BREAK",
      payload.action_target,
    );
    return {
      acknowledged: true,
      audit_id: auditId,
      applied_at_epoch_ms: Date.now(),
    };
  }

  purgePublicCache(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
    payload: PublicCachePurgeRequest,
  ): ActionAckResponse {
    const state = this.authorize(deploymentRegion, headerRegion, claims, ["DEVOPS"]);
    if (!isValidSha256Hex(payload.content_sha256)) {
      throw new StoreServiceError(422, "SCHEMA_INVARIANT_VIOLATION", "SHA-256 哈希格式不合法");
    }
    state.lufsBacklogCount = Math.max(0, state.lufsBacklogCount - 1);
    const auditId = this.appendAudit(state, claims, "PUBLIC_CACHE_PURGE", payload.content_sha256);
    return {
      acknowledged: true,
      audit_id: auditId,
      applied_at_epoch_ms: Date.now(),
    };
  }

  searchSanitizedLogs(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
    query: SanitizedLogSearchQuery,
  ): { readonly records: readonly SanitizedExceptionRecord[] } {
    const state = this.authorize(deploymentRegion, headerRegion, claims, ["DEVOPS", "APPROVER"]);
    const filtered = state.sanitizedLogs.filter((rec) => {
      const inWindow =
        rec.occurred_at_epoch_ms >= query.start_epoch_ms &&
        rec.occurred_at_epoch_ms <= query.end_epoch_ms;
      const serviceOk = !query.service_name || rec.service_name === query.service_name;
      const errOk = !query.error_code || rec.error_code === query.error_code;
      const taskOk = !query.ephemeral_task_id || rec.ephemeral_task_id === query.ephemeral_task_id;
      return inWindow && serviceOk && errOk && taskOk;
    });
    return { records: filtered };
  }

  exportSanitizedLogs(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
    payload: SanitizedLogExportRequest,
  ): SanitizedExceptionLogExport {
    const state = this.authorize(deploymentRegion, headerRegion, claims, ["DEVOPS"]);
    const searchQuery: SanitizedLogSearchQuery = {
      start_epoch_ms: payload.start_epoch_ms,
      end_epoch_ms: payload.end_epoch_ms,
      ...(payload.service_name ? { service_name: payload.service_name } : {}),
      ...(payload.error_code ? { error_code: payload.error_code } : {}),
    };
    const { records } = this.searchSanitizedLogs(
      deploymentRegion,
      headerRegion,
      claims,
      searchQuery,
    );
    const serializedBytes = new TextEncoder().encode(JSON.stringify(records)).byteLength;
    if (
      records.length > DEFAULT_GOVERNANCE_THRESHOLDS.n_log_exp_max ||
      serializedBytes > DEFAULT_GOVERNANCE_THRESHOLDS.b_log_exp_bytes
    ) {
      throw new StoreServiceError(422, "EXPORT_LIMIT_EXCEEDED");
    }
    state.nextSequence += 1;
    const exportId = `exp_log_${state.nextSequence}`;
    this.appendAudit(state, claims, "SANITIZED_LOG_EXPORT", exportId);
    return {
      export_id: exportId,
      region_code: state.regionCode,
      exported_at_epoch_ms: Date.now(),
      exported_by_admin_id: claims.admin_id,
      record_count: records.length,
      payload_size_bytes: serializedBytes,
      records,
    };
  }

  getOperationsOverview(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
  ): OperationsOverviewResponse {
    this.authorize(deploymentRegion, headerRegion, claims, [
      "DEVOPS",
      "PM",
      "OPERATIONS",
      "APPROVER",
    ]);
    const showFinance = canViewFinancialMetrics(claims.roles);
    return {
      active_sse_streams: 312,
      new_registered_accounts: 1840,
      dau_devices: 14_620,
      wau_devices: 42_900,
      mau_devices: 118_500,
      tier_counts: {
        free_accounts: 94_200,
        plus_accounts: 19_100,
        pro_accounts: 5_200,
      },
      free_to_paid_conversion_pct: 15.0,
      renewal_rate_pct: 86.4,
      churn_rate_pct: 4.2,
      quota_402_blocks: 1420,
      quota_handover_events: 890,
      post_exhaustion_upgrade_24h_pct: 16.7,
      financial_fields_visible: showFinance,
      net_subscription_revenue: showFinance ? 29_145.0 : null,
    };
  }

  getComputeCosts(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
  ): ComputeCostReportResponse {
    this.authorize(deploymentRegion, headerRegion, claims, [
      "DEVOPS",
      "PM",
      "OPERATIONS",
      "APPROVER",
    ]);
    const showFinance = canViewFinancialMetrics(claims.roles);
    return {
      input_tokens_total: 148_200_000,
      output_tokens_total: 39_600_000,
      tts_primary_chars_total: 82_400_000,
      tts_hedged_extra_chars_total: 6_180_000,
      synthesized_standard_sec_total: 5_490_000,
      public_cache_saved_sec_total: 6_590_000,
      financial_fields_visible: showFinance,
      estimated_total_cost: showFinance ? 10_820.4 : null,
      estimated_hedged_extra_cost: showFinance ? 712.8 : null,
      estimated_cache_saved_cost: showFinance ? 8_910.0 : null,
      cost_to_revenue_ratio_pct: showFinance ? 37.1 : null,
      cost_warn_threshold_pct: showFinance ? DEFAULT_GOVERNANCE_THRESHOLDS.theta_cost_warn : null,
      cost_warn_triggered: true,
      stage_breakdown: [
        { llm_stage: "POST_SUMMARY", input_tokens: 34_100_000, output_tokens: 8_200_000 },
        {
          llm_stage: "COMMENT_SELECTION_AND_TRANSITION",
          input_tokens: 58_400_000,
          output_tokens: 14_900_000,
        },
        {
          llm_stage: "CROSS_LANG_TRANSLATION",
          input_tokens: 41_200_000,
          output_tokens: 13_800_000,
        },
        { llm_stage: "SANITY_POLARITY_CHECK", input_tokens: 14_500_000, output_tokens: 2_700_000 },
      ],
    };
  }

  getRateCards(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
  ): { readonly rate_cards: readonly ProviderRateCard[] } {
    const state = this.authorize(deploymentRegion, headerRegion, claims, [
      "PM",
      "OPERATIONS",
      "APPROVER",
    ]);
    return { rate_cards: [...state.rateCards] };
  }

  upsertRateCard(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
    payload: UpsertRateCardRequest,
  ): ProviderRateCard {
    const state = this.authorize(deploymentRegion, headerRegion, claims, ["OPERATIONS"]);
    state.nextSequence += 1;
    const card: ProviderRateCard = {
      rate_card_id: `rc_${state.nextSequence}`,
      provider_kind: payload.provider_kind,
      provider_name: payload.provider_name,
      currency_code: payload.currency_code,
      input_per_1k_tokens_cost: payload.input_per_1k_tokens_cost,
      output_per_1k_tokens_cost: payload.output_per_1k_tokens_cost,
      synth_per_10k_chars_cost: payload.synth_per_10k_chars_cost,
      effective_from_epoch_ms: Date.now(),
    };
    state.rateCards.unshift(card);
    this.appendAudit(state, claims, "RATE_CARD_UPDATE", card.rate_card_id);
    return card;
  }

  getSamplePosts(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
  ): { readonly samples: readonly StaticSamplePostItem[] } {
    const state = this.authorize(deploymentRegion, headerRegion, claims, [
      "PM",
      "OPERATIONS",
      "APPROVER",
    ]);
    return { samples: [...state.samplePosts] };
  }

  getBehaviorInsights(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
  ): ProductBehaviorInsightsResponse {
    this.authorize(deploymentRegion, headerRegion, claims, [
      "DEVOPS",
      "PM",
      "OPERATIONS",
      "APPROVER",
    ]);
    return {
      overall_completion_rate_pct: 68.4,
      target_completion_rate_pct: 65.0,
      post_body_early_skip_pct: 11.2,
      comment_mid_skip_pct: 16.5,
      rewind_trigger_rate_pct: 9.8,
      offline_fallback_play_pct: 3.4,
      density_distribution: {
        brief_pct: 26.0,
        standard_pct: 58.5,
        deep_pct: 15.5,
      },
      director_mode_distribution: [
        { director_mode: "ROUNDTABLE", share_pct: 42.0, completion_rate_pct: 71.2 },
        { director_mode: "SOLO_RADIO", share_pct: 24.5, completion_rate_pct: 66.8 },
        { director_mode: "FIRESIDE", share_pct: 16.0, completion_rate_pct: 69.5 },
        { director_mode: "RAPID_FIRE", share_pct: 11.5, completion_rate_pct: 63.1 },
        { director_mode: "CROWDSOURCED_LIST", share_pct: 6.0, completion_rate_pct: 67.0 },
      ],
    };
  }

  getRuntimeParams(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
  ): RuntimeParamsResponse {
    const state = this.authorize(deploymentRegion, headerRegion, claims, [
      "DEVOPS",
      "PM",
      "OPERATIONS",
      "APPROVER",
    ]);
    return {
      active_version_seq: state.activeVersionSeq,
      active_params: cloneRuntimeParams(state.activeParams),
      history: [...state.paramHistory],
    };
  }

  getAbExperiments(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
  ): { readonly experiments: readonly AbExperimentItem[] } {
    const state = this.authorize(deploymentRegion, headerRegion, claims, [
      "PM",
      "DEVOPS",
      "OPERATIONS",
      "APPROVER",
    ]);
    return { experiments: [...state.experiments] };
  }

  listChangeRequests(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
    approvalStatus?: ApprovalStatus,
  ): { readonly requests: readonly ChangeRequestItem[] } {
    const state = this.authorize(deploymentRegion, headerRegion, claims, [
      "DEVOPS",
      "PM",
      "OPERATIONS",
      "SUPPORT",
      "APPROVER",
    ]);
    const list = approvalStatus
      ? state.changeRequests.filter((item) => item.approval_status === approvalStatus)
      : state.changeRequests;
    return { requests: [...list] };
  }

  private validateRuntimeParamsRequest(
    state: RegionalMutableState,
    afterObj: Record<string, unknown>,
  ): { beforeObj: Record<string, unknown>; goldenPassed: boolean } {
    const parsed = tryParseRuntimeParams(afterObj);
    if (!parsed || !validateRuntimeParams(parsed).valid) {
      throw new StoreServiceError(422, "SCHEMA_INVARIANT_VIOLATION");
    }
    const goldenRes = evaluateGoldenEvalPreview(parsed);
    if (!goldenRes.passed) {
      throw new StoreServiceError(422, "GOLDEN_GATE_REJECTED", goldenRes.reason ?? undefined);
    }
    return { beforeObj: toPlainObject(state.activeParams), goldenPassed: true };
  }

  private validateIncomingChangePayload(
    state: RegionalMutableState,
    payload: SubmitChangeRequestPayload,
  ): { beforeObj: Record<string, unknown>; goldenPassed: boolean } {
    const afterObj = toPlainObject(payload.after_payload);
    switch (payload.request_kind) {
      case "RUNTIME_PARAMS":
        return this.validateRuntimeParamsRequest(state, afterObj);
      case "AB_EXPERIMENT":
        return {
          beforeObj: validateAbExperimentProposalObj(state, afterObj),
          goldenPassed: true,
        };
      case "QUOTA_COMPENSATION":
        return { beforeObj: validateQuotaCompProposal(afterObj), goldenPassed: false };
      case "PROVIDER_ROUTING":
        validateProviderRoutingProposal(afterObj);
        return { beforeObj: {}, goldenPassed: false };
      case "STATIC_SAMPLE_POST":
        validateStaticSampleProposal(afterObj);
        return { beforeObj: {}, goldenPassed: false };
      case "CLOUD_DEGRADE_SWITCH":
        validateCloudDegradeProposal(afterObj);
        return { beforeObj: {}, goldenPassed: false };
    }
  }

  submitChangeRequest(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
    payload: SubmitChangeRequestPayload,
  ): ChangeRequestItem {
    const state = this.authorize(
      deploymentRegion,
      headerRegion,
      claims,
      INITIATOR_ROLES_BY_KIND[payload.request_kind],
    );
    const { beforeObj, goldenPassed } = this.validateIncomingChangePayload(state, payload);
    state.nextSequence += 1;
    const prefix = state.regionCode === "CN-Region" ? "cn" : "gl";
    const allowedInitiators = INITIATOR_ROLES_BY_KIND[payload.request_kind];
    const matchedRole =
      claims.roles.find((r) => allowedInitiators.includes(r)) ?? claims.roles[0] ?? "DEVOPS";
    const created: ChangeRequestItem = {
      request_id: `cr_${prefix}_${state.nextSequence}`,
      region_code: state.regionCode,
      request_kind: payload.request_kind,
      approval_status: "PENDING_APPROVAL",
      proposed_by_admin_id: claims.admin_id,
      proposed_by_role: matchedRole,
      before_payload: beforeObj,
      after_payload: toPlainObject(payload.after_payload),
      schema_check_passed: true,
      golden_gate_passed: goldenPassed,
      ticket_ref_id: payload.ticket_ref_id ?? null,
      approved_by_admin_id: null,
      review_comment: null,
      created_at_epoch_ms: Date.now(),
      reviewed_at_epoch_ms: null,
    };
    state.changeRequests.unshift(created);
    this.appendAudit(state, claims, "CHANGE_REQUEST_SUBMIT", created.request_id);
    return created;
  }

  private applyApprovedEffect(state: RegionalMutableState, item: ChangeRequestItem): void {
    if (item.request_kind === "RUNTIME_PARAMS") {
      const parsed = tryParseRuntimeParams(item.after_payload);
      if (parsed) {
        state.activeVersionSeq += 1;
        state.activeParams = parsed;
        state.paramHistory.unshift({
          snapshot_id: `snap_v${state.activeVersionSeq}`,
          version_seq: state.activeVersionSeq,
          params_sha256: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
          source_request_id: item.request_id,
          activated_at_epoch_ms: Date.now(),
        });
      }
      return;
    }
    if (item.request_kind === "QUOTA_COMPENSATION") {
      this.applyCompensationToAccount(state, item.after_payload);
      return;
    }
    if (item.request_kind === "AB_EXPERIMENT") {
      this.applyExperimentEffect(state, item);
      return;
    }
    if (item.request_kind === "STATIC_SAMPLE_POST") {
      this.applySamplePostEffect(state, item.after_payload);
      return;
    }
    if (item.request_kind === "CLOUD_DEGRADE_SWITCH") {
      state.cloudDegradeActive = item.after_payload.cloud_degrade_active === true;
    }
  }

  private applyCompensationToAccount(
    state: RegionalMutableState,
    afterPayload: Record<string, unknown>,
  ): void {
    const targetId = String(afterPayload.masked_account_id ?? "");
    const addSec = Number(afterPayload.compensation_standard_sec ?? 0);
    const match = state.accounts.find((entry) => entry.view.masked_account_id === targetId);
    if (match && addSec > 0) {
      match.view = {
        ...match.view,
        remaining_monthly_standard_sec: match.view.remaining_monthly_standard_sec + addSec,
        recent_ledger_events: [
          {
            occurred_at_epoch_ms: Date.now(),
            delta_standard_sec: addSec,
            event_code: "ADMIN_COMPENSATION_CREDIT",
            cache_hit_exempt: false,
          },
          ...match.view.recent_ledger_events,
        ],
      };
    }
  }

  private applyExperimentEffect(state: RegionalMutableState, item: ChangeRequestItem): void {
    const expName = String(item.after_payload.experiment_name ?? `实验 ${item.request_id}`);
    const layerKey = String(item.after_payload.layer_key ?? "reranker_weights");
    const trafficPct = Number(item.after_payload.traffic_allocation_pct ?? 10);
    state.experiments.unshift({
      experiment_id: `exp_${item.request_id}`,
      experiment_name: expName,
      experiment_status: "RUNNING",
      layer_key: layerKey,
      traffic_allocation_pct: trafficPct,
      control_completion_rate_pct: 68.4,
      treatment_completion_rate_pct: 70.1,
      control_ttfa_p95_ms: 1180,
      treatment_ttfa_p95_ms: 1188,
    });
  }

  private applySamplePostEffect(
    state: RegionalMutableState,
    afterPayload: Record<string, unknown>,
  ): void {
    const sampleId = String(afterPayload.sample_id ?? "");
    const idx = state.samplePosts.findIndex((s) => s.sample_id === sampleId);
    const existing = idx >= 0 ? state.samplePosts[idx] : undefined;
    const updatedItem: StaticSamplePostItem = {
      sample_id: sampleId,
      title: String(afterPayload.title ?? ""),
      language_code: String(afterPayload.language_code ?? "zh-CN"),
      manifest_url: String(afterPayload.manifest_url ?? ""),
      package_sha256: String(afterPayload.package_sha256 ?? ""),
      package_size_bytes: Number(afterPayload.package_size_bytes ?? 1),
      is_published: Boolean(afterPayload.is_published),
      completion_rate_pct: existing?.completion_rate_pct ?? 75.0,
      signup_conversion_pct: existing?.signup_conversion_pct ?? 15.0,
    };
    if (idx >= 0) {
      state.samplePosts[idx] = updatedItem;
    } else {
      state.samplePosts.unshift(updatedItem);
    }
  }

  approveChangeRequest(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
    requestId: string,
    reviewComment: string,
  ): ChangeRequestItem {
    const state = this.authorize(deploymentRegion, headerRegion, claims, ["APPROVER"]);
    const idx = state.changeRequests.findIndex((r) => r.request_id === requestId);
    const existing = idx >= 0 ? state.changeRequests[idx] : undefined;
    if (!existing) {
      throw new StoreServiceError(404, "RESOURCE_NOT_FOUND");
    }
    const decision = canApproveChangeRequest({
      approverAdminId: claims.admin_id,
      approverRoles: claims.roles,
      proposedByAdminId: existing.proposed_by_admin_id,
      approvalStatus: existing.approval_status,
    });
    if (!decision.allowed) {
      throw new StoreServiceError(
        decision.reason === "NOT_PENDING_STATUS" ? 422 : 403,
        decision.reason === "NOT_PENDING_STATUS"
          ? "SCHEMA_INVARIANT_VIOLATION"
          : "MAKER_CHECKER_VIOLATION",
      );
    }
    const updated: ChangeRequestItem = {
      ...existing,
      approval_status: "APPROVED",
      approved_by_admin_id: claims.admin_id,
      review_comment: reviewComment,
      reviewed_at_epoch_ms: Date.now(),
    };
    state.changeRequests[idx] = updated;
    this.applyApprovedEffect(state, updated);
    this.appendAudit(state, claims, "CHANGE_REQUEST_APPROVE", updated.request_id, claims.admin_id);
    return updated;
  }

  rejectChangeRequest(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
    requestId: string,
    reviewComment: string,
  ): ChangeRequestItem {
    const state = this.authorize(deploymentRegion, headerRegion, claims, ["APPROVER"]);
    const idx = state.changeRequests.findIndex((r) => r.request_id === requestId);
    const existing = idx >= 0 ? state.changeRequests[idx] : undefined;
    if (!existing) {
      throw new StoreServiceError(404, "RESOURCE_NOT_FOUND");
    }
    if (existing.proposed_by_admin_id === claims.admin_id) {
      throw new StoreServiceError(403, "MAKER_CHECKER_VIOLATION");
    }
    if (existing.approval_status !== "PENDING_APPROVAL") {
      throw new StoreServiceError(422, "SCHEMA_INVARIANT_VIOLATION");
    }
    const updated: ChangeRequestItem = {
      ...existing,
      approval_status: "REJECTED",
      approved_by_admin_id: claims.admin_id,
      review_comment: reviewComment,
      reviewed_at_epoch_ms: Date.now(),
    };
    state.changeRequests[idx] = updated;
    this.appendAudit(state, claims, "CHANGE_REQUEST_REJECT", updated.request_id, claims.admin_id);
    return updated;
  }

  lookupAccount(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
    payload: AccountLookupRequest,
  ): SanitizedAccountSupportView {
    const state = this.authorize(deploymentRegion, headerRegion, claims, ["SUPPORT", "APPROVER"]);
    const ticket = payload.ticket_ref_id.trim();
    const acctId = payload.exact_masked_account_id?.trim() ?? "";
    const txId = payload.store_transaction_id?.trim() ?? "";
    const hasWildcard = /[*%?]/.test(acctId) || /[*%?]/.test(txId);
    if (hasWildcard || ticket.length < 4 || (acctId.length < 6 && txId.length < 6)) {
      throw new StoreServiceError(422, "EXACT_CREDENTIAL_REQUIRED");
    }
    const found = state.accounts.find(
      (entry) =>
        (acctId.length === 0 || entry.view.masked_account_id === acctId) &&
        (txId.length === 0 || entry.storeTransactionId === txId),
    );
    this.appendAudit(state, claims, "SINGLE_ACCOUNT_LOOKUP", acctId || txId);
    if (!found) {
      throw new StoreServiceError(404, "RESOURCE_NOT_FOUND");
    }
    return found.view;
  }

  listErasureJobs(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
    jobStatus?: ErasureJobStatus,
  ): { readonly jobs: readonly ErasureTrackingJobItem[] } {
    const state = this.authorize(deploymentRegion, headerRegion, claims, [
      "DEVOPS",
      "SUPPORT",
      "APPROVER",
    ]);
    const list = jobStatus
      ? state.erasureJobs.filter((j) => j.job_status === jobStatus)
      : state.erasureJobs;
    return { jobs: [...list] };
  }

  retryErasureJob(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
    jobId: string,
  ): ErasureTrackingJobItem {
    const state = this.authorize(deploymentRegion, headerRegion, claims, ["DEVOPS"]);
    const idx = state.erasureJobs.findIndex((j) => j.job_id === jobId);
    const existing = idx >= 0 ? state.erasureJobs[idx] : undefined;
    if (!existing) {
      throw new StoreServiceError(404, "RESOURCE_NOT_FOUND");
    }
    const updated: ErasureTrackingJobItem = {
      ...existing,
      job_status: "RETRYING_SUBSTEP",
      private_keys_shredded: true,
    };
    state.erasureJobs[idx] = updated;
    this.appendAudit(state, claims, "ERASURE_SUBSTEP_RETRY", jobId);
    return updated;
  }

  listAuditLogs(
    deploymentRegion: RegionCode,
    headerRegion: RegionCode,
    claims: AdminBearerTokenPayload,
    limit = 50,
  ): { readonly entries: readonly AdminAuditLogEntry[] } {
    const state = this.authorize(deploymentRegion, headerRegion, claims, ["APPROVER"]);
    return { entries: state.auditLogs.slice(0, Math.max(1, Math.min(200, limit))) };
  }
}
