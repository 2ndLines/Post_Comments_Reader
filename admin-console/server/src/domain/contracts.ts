import { z } from "zod";

// ============================================================================
// 1. Authoritative Shared & Admin Closed Enumerations
// ============================================================================

export const RegionCodeSchema = z.enum(["CN-Region", "Global-Region"]);
export type RegionCode = z.infer<typeof RegionCodeSchema>;

export const CacheDomainSchema = z.enum(["PUBLIC", "PRIVATE"]);
export type CacheDomain = z.infer<typeof CacheDomainSchema>;

export const SubscriptionTierSchema = z.enum(["FREE", "PLUS", "PRO"]);
export type SubscriptionTier = z.infer<typeof SubscriptionTierSchema>;

export const DirectorModeSchema = z.enum([
  "SOLO_RADIO",
  "ROUNDTABLE",
  "FIRESIDE",
  "RAPID_FIRE",
  "CROWDSOURCED_LIST",
]);
export type DirectorMode = z.infer<typeof DirectorModeSchema>;

export const DensityTierSchema = z.enum(["BRIEF", "STANDARD", "DEEP"]);
export type DensityTier = z.infer<typeof DensityTierSchema>;

export const Sha256HexSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const AdminRoleSchema = z.enum(["DEVOPS", "PM", "OPERATIONS", "SUPPORT", "APPROVER"]);
export type AdminRole = z.infer<typeof AdminRoleSchema>;

export const ChangeRequestKindSchema = z.enum([
  "RUNTIME_PARAMS",
  "PROVIDER_ROUTING",
  "CLOUD_DEGRADE_SWITCH",
  "STATIC_SAMPLE_POST",
  "AB_EXPERIMENT",
  "QUOTA_COMPENSATION",
]);
export type ChangeRequestKind = z.infer<typeof ChangeRequestKindSchema>;

export const ApprovalStatusSchema = z.enum([
  "DRAFT",
  "PENDING_APPROVAL",
  "APPROVED",
  "REJECTED",
  "ROLLED_BACK",
]);
export type ApprovalStatus = z.infer<typeof ApprovalStatusSchema>;

export const ExperimentStatusSchema = z.enum(["DRAFT", "RUNNING", "PAUSED", "CONCLUDED"]);
export type ExperimentStatus = z.infer<typeof ExperimentStatusSchema>;

export const LlmPipelineStageSchema = z.enum([
  "POST_SUMMARY",
  "COMMENT_SELECTION_AND_TRANSITION",
  "CROSS_LANG_TRANSLATION",
  "SANITY_POLARITY_CHECK",
]);
export type LlmPipelineStage = z.infer<typeof LlmPipelineStageSchema>;

export const TtsRouteRoleSchema = z.enum(["PRIMARY", "BACKUP_HEDGED"]);
export type TtsRouteRole = z.infer<typeof TtsRouteRoleSchema>;

export const CompensationReasonSchema = z.enum([
  "SYSTEM_FAULT_DEDUCTION",
  "STORE_CALLBACK_DELAY",
  "SLO_DEGRADATION_REDRESS",
]);
export type CompensationReason = z.infer<typeof CompensationReasonSchema>;

export const ErasureJobStatusSchema = z.enum([
  "QUEUED",
  "IN_PROGRESS",
  "RETRYING_SUBSTEP",
  "SLA_BREACH_RISK",
  "COMPLETED",
]);
export type ErasureJobStatus = z.infer<typeof ErasureJobStatusSchema>;

export const AuditActionKindSchema = z.enum([
  "ADMIN_LOGIN",
  "ADMIN_LOGOUT",
  "CHANGE_REQUEST_SUBMIT",
  "CHANGE_REQUEST_APPROVE",
  "CHANGE_REQUEST_REJECT",
  "CHANGE_REQUEST_ROLLBACK",
  "EMERGENCY_TTS_CIRCUIT_BREAK",
  "PUBLIC_CACHE_PURGE",
  "SANITIZED_LOG_EXPORT",
  "RATE_CARD_UPDATE",
  "SINGLE_ACCOUNT_LOOKUP",
  "ERASURE_SUBSTEP_RETRY",
]);
export type AuditActionKind = z.infer<typeof AuditActionKindSchema>;

export const AdminErrorCodeSchema = z.enum([
  "ADMIN_UNAUTHENTICATED",
  "ADMIN_MFA_REQUIRED",
  "ADMIN_SESSION_IDLE_EXPIRED",
  "ADMIN_REGION_MISMATCH",
  "ADMIN_RBAC_FORBIDDEN",
  "MAKER_CHECKER_VIOLATION",
  "SCHEMA_INVARIANT_VIOLATION",
  "GOLDEN_GATE_REJECTED",
  "COMPENSATION_CAP_EXCEEDED",
  "EXPORT_LIMIT_EXCEEDED",
  "EXACT_CREDENTIAL_REQUIRED",
  "RESOURCE_NOT_FOUND",
]);
export type AdminErrorCode = z.infer<typeof AdminErrorCodeSchema>;

// ============================================================================
// 2. Parameterized Governance Thresholds Configuration
// ============================================================================

export const AdminGovernanceConfigSchema = z
  .object({
    serverRegion: RegionCodeSchema,
    idleTimeoutMin: z.number().int().min(1),
    opsAuditRetentionDays: z.number().int().min(1),
    logExportMaxCount: z.number().int().min(1),
    logExportMaxBytes: z.number().int().min(256),
    abTrafficMaxPct: z.number().gt(0).max(50),
    costWarnThresholdPct: z.number().gt(0).lt(100),
    compensationMaxSec: z.number().int().min(1),
    erasureSlaBreachWarnMin: z.number().int().min(1),
    targetCompletionRatePct: z.number().gt(0).lt(100),
  })
  .strict();
export type AdminGovernanceConfig = z.infer<typeof AdminGovernanceConfigSchema>;

export const DEFAULT_GOVERNANCE_CONFIG: AdminGovernanceConfig = {
  serverRegion: "CN-Region",
  idleTimeoutMin: 30,
  opsAuditRetentionDays: 180,
  logExportMaxCount: 500,
  logExportMaxBytes: 1_048_576,
  abTrafficMaxPct: 50,
  costWarnThresholdPct: 35,
  compensationMaxSec: 3600,
  erasureSlaBreachWarnMin: 180,
  targetCompletionRatePct: 65,
};

// ============================================================================
// 3. Runtime Parameters Contract (contracts/runtime_params.schema.json)
// ============================================================================

export const RuntimeParamsSchema = z
  .object({
    selection: z
      .object({
        n_brief: z.number().int().min(1),
        n_min: z.number().int().min(1),
        n_max: z.number().int().min(1),
        n_deep: z.number().int().min(2),
      })
      .strict(),
    ingestion: z
      .object({
        n_pre_posts: z.number().int().min(1),
        c_batch_comments: z.number().int().min(10),
        n_redir_max: z.number().int().min(0).max(10),
        b_max_bytes: z.number().int().min(65536),
        tau_lineage: z.number().gt(0).max(1),
        ext_grab_timeout_ms: z.number().int().min(500).max(2500),
      })
      .strict(),
    reranker: z
      .object({
        w_u: z.number().min(0),
        w_d: z.number().min(0),
        w_s: z.number().min(0),
        w_t: z.number().min(0),
        l_sat: z.number().int().min(1),
        theta_brief: z.number().gt(0).lt(1),
        theta_junk: z.number().gt(0).lt(1),
        beta_op: z.number().gt(1),
        beta_warn: z.number().gt(1),
        t_half_hours: z.number().gt(0),
      })
      .strict(),
    synthesis: z
      .object({
        k_voice: z.number().int().min(4),
        eta_pub_target_pct: z.number().gt(0).lt(100),
        t_hedge_ms: z.number().int().min(50),
        t_tts_timeout_ms: z.number().int().min(100),
        t_utt_max_sec: z.number().int().min(5),
        t_sil_max_ms: z.number().int().min(200),
        t_priv_ttl_min: z.number().int().min(1),
        target_loudness_lufs: z.number(),
        max_true_peak_dbtp: z.number(),
        pause_turn_ms: z.number().int().min(50),
        pause_topic_ms: z.number().int().min(50),
        pause_narrative_ms: z.number().int().min(50),
      })
      .strict(),
    client_limits: z
      .object({
        ext_ram_max_bytes: z.number().int().max(15_728_640),
        bg_ram_max_bytes: z.number().int().min(16_777_216),
        audio_lru_max_bytes: z.number().int().max(104_857_600),
        db_hwm_bytes: z.number().int().min(10_485_760),
        disk_total_max_bytes: z.number().int().max(419_430_400),
        unbookmarked_retention_days: z.number().int().min(1),
        audio_preload_buffer_sec: z.number().min(2),
        prev_guard_sec: z.number().min(1),
        rewind_step_sec: z.number().min(5),
      })
      .strict(),
    commercial: z
      .object({
        q_free_standard_sec: z.number().int().min(0),
        q_plus_standard_sec: z.number().int().min(0),
        q_pro_standard_sec: z.number().int().min(0),
        p_plus_usd: z.number().min(0),
        p_pro_usd: z.number().min(0),
        r_daily_fup: z.number().int().min(1),
      })
      .strict(),
  })
  .strict();
export type RuntimeParams = z.infer<typeof RuntimeParamsSchema>;

// ============================================================================
// 4. Zero-Trust Auth Claims & Request Header/Query/Body Schemas
// ============================================================================

export const AdminBearerClaimsSchema = z
  .object({
    admin_id: z.string().min(1).max(64),
    display_name: z.string().min(1).max(128),
    bound_region: RegionCodeSchema,
    roles: z.array(AdminRoleSchema),
    mfa_verified: z.boolean(),
    last_active_epoch_ms: z.number().int().nonnegative().optional(),
  })
  .strict();
export type AdminBearerClaims = z.infer<typeof AdminBearerClaimsSchema>;

export const AdminLoginRequestSchema = z
  .object({
    admin_id: z.string().min(3).max(64),
    password: z.string().min(6).max(128),
    mfa_code: z.string().regex(/^\d{6}$/),
  })
  .strict();
export type AdminLoginRequest = z.infer<typeof AdminLoginRequestSchema>;

export const AdminLoginResponseSchema = z
  .object({
    access_token: z.string().min(16),
    csrf_token: z.string().min(16),
    expires_at_epoch_ms: z.number().int().positive(),
    profile: z
      .object({
        admin_id: z.string(),
        display_name: z.string(),
        bound_region: RegionCodeSchema,
        roles: z.array(AdminRoleSchema).min(1),
        mfa_verified: z.boolean(),
        idle_timeout_min: z.number().int().min(1),
      })
      .strict(),
  })
  .strict();
export type AdminLoginResponse = z.infer<typeof AdminLoginResponseSchema>;

export const IdempotencyKeyHeaderSchema = z.string().min(12).max(64);

export const WindowMinutesQuerySchema = z
  .object({
    window_min: z.coerce.number().int().min(5).max(10080).default(60),
  })
  .strict();

const IsoDateStringSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const DateRangeQuerySchema = z
  .object({
    start_date: IsoDateStringSchema,
    end_date: IsoDateStringSchema,
  })
  .strict();

export const EmergencyCircuitBreakRequestSchema = z
  .object({
    action_target: z.enum(["PRIMARY_TTS_CIRCUIT_OPEN", "CLOUD_FULL_DEGRADE_MODE"]),
    enable_flag: z.boolean(),
    incident_reason: z.string().min(4).max(300),
  })
  .strict();
export type EmergencyCircuitBreakRequest = z.infer<typeof EmergencyCircuitBreakRequestSchema>;

export const PublicCachePurgeRequestSchema = z
  .object({
    content_sha256: Sha256HexSchema,
    reason_code: z.enum(["LOUDNESS_OUT_OF_SPEC", "CORRUPTED_FRAME", "COMPLIANCE_TAKEDOWN"]),
  })
  .strict();
export type PublicCachePurgeRequest = z.infer<typeof PublicCachePurgeRequestSchema>;

export const LogSearchQuerySchema = z
  .object({
    service_name: z.enum(["backend-bff", "backend-orchestrator"]).optional(),
    error_code: z.string().min(1).max(64).optional(),
    ephemeral_task_id: z.string().min(1).max(64).optional(),
    start_epoch_ms: z.coerce.number().int().min(0),
    end_epoch_ms: z.coerce.number().int().min(0),
  })
  .strict();
export type LogSearchQuery = z.infer<typeof LogSearchQuerySchema>;

export const LogExportRequestSchema = z
  .object({
    service_name: z.enum(["backend-bff", "backend-orchestrator"]).optional(),
    error_code: z.string().min(1).max(64).optional(),
    start_epoch_ms: z.number().int().min(0),
    end_epoch_ms: z.number().int().min(0),
  })
  .strict();
export type LogExportRequest = z.infer<typeof LogExportRequestSchema>;

export const UpsertRateCardRequestSchema = z
  .object({
    provider_kind: z.enum(["LLM", "TTS"]),
    provider_name: z.string().min(2).max(64),
    currency_code: z.string().length(3),
    input_per_1k_tokens_cost: z.number().min(0),
    output_per_1k_tokens_cost: z.number().min(0),
    synth_per_10k_chars_cost: z.number().min(0),
  })
  .strict();
export type UpsertRateCardRequest = z.infer<typeof UpsertRateCardRequestSchema>;

export const ChangeRequestListQuerySchema = z
  .object({
    approval_status: ApprovalStatusSchema.optional(),
  })
  .strict();

export const SubmitChangeRequestPayloadSchema = z
  .object({
    request_kind: ChangeRequestKindSchema,
    ticket_ref_id: z.string().min(1).max(64).optional(),
    after_payload: z.record(z.string(), z.unknown()),
  })
  .strict();
export type SubmitChangeRequestPayload = z.infer<typeof SubmitChangeRequestPayloadSchema>;

export const ReviewChangeRequestPayloadSchema = z
  .object({
    review_comment: z.string().min(2).max(500),
  })
  .strict();
export type ReviewChangeRequestPayload = z.infer<typeof ReviewChangeRequestPayloadSchema>;

export const AccountLookupRequestSchema = z
  .object({
    exact_masked_account_id: z.string().max(64).optional(),
    store_transaction_id: z.string().max(128).optional(),
    ticket_ref_id: z.string().min(4).max(64),
  })
  .strict();
export type AccountLookupRequest = z.infer<typeof AccountLookupRequestSchema>;

export const ErasureJobListQuerySchema = z
  .object({
    job_status: ErasureJobStatusSchema.optional(),
  })
  .strict();

export const AuditLogQuerySchema = z
  .object({
    limit: z.coerce.number().int().min(1).max(200).default(50),
  })
  .strict();

// Sub-payload schemas for SubmitChangeRequestPayload.after_payload
export const QuotaCompensationPayloadSchema = z
  .object({
    masked_account_id: z.string().min(6).max(64),
    compensation_standard_sec: z.number().int().min(1),
    reason: CompensationReasonSchema,
  })
  .strict();
export type QuotaCompensationPayload = z.infer<typeof QuotaCompensationPayloadSchema>;

export const AbExperimentProposalPayloadSchema = z
  .object({
    experiment_name: z.string().min(2).max(128),
    layer_key: z.string().min(2).max(64),
    traffic_allocation_pct: z.number(),
    control_params: z.record(z.string(), z.unknown()).optional(),
    treatment_params: z.record(z.string(), z.unknown()),
  })
  .strict();

export const ProviderRoutingProposalPayloadSchema = z
  .object({
    primary_provider_name: z.string().min(2).max(64),
    backup_provider_name: z.string().min(2).max(64),
    primary_weight_pct: z.number().min(0).max(100),
  })
  .strict();

export const CloudDegradeProposalPayloadSchema = z
  .object({
    cloud_degrade_active: z.boolean(),
    reason: z.string().min(4).max(300),
  })
  .strict();

export const StaticSamplePostProposalPayloadSchema = z
  .object({
    sample_id: z.string().min(3).max(64),
    title: z.string().min(2).max(200),
    language_code: z.string().min(2).max(16),
    manifest_url: z.string().url(),
    package_sha256: Sha256HexSchema,
    package_size_bytes: z.number().int().min(1),
    is_published: z.boolean(),
  })
  .strict();

// ============================================================================
// 5. Sanitized Exception Log Export Contract
//    (contracts/admin/sanitized_log_export.schema.json)
// ============================================================================

export const StackFrameSchema = z
  .object({
    module_file: z.string().regex(/^[A-Za-z0-9_./-]+$/),
    line_number: z.number().int().min(1),
    symbol_name: z.string().min(1).max(128),
  })
  .strict();
export type StackFrame = z.infer<typeof StackFrameSchema>;

export const SanitizedExceptionRecordSchema = z
  .object({
    event_id: z.string().min(8).max(64),
    occurred_at_epoch_ms: z.number().int().min(0),
    region_code: RegionCodeSchema,
    service_name: z.enum(["backend-bff", "backend-orchestrator"]),
    service_version: z.string().min(1).max(32),
    ephemeral_task_id: z.string().min(8).max(64),
    error_code: z.string().regex(/^[A-Z0-9_]+$/),
    status_code: z.number().int().min(100).max(599),
    elapsed_ms: z.number().int().min(0),
    stack_frames: z.array(StackFrameSchema).max(32),
  })
  .strict();
export type SanitizedExceptionRecord = z.infer<typeof SanitizedExceptionRecordSchema>;

export const SanitizedLogExportSchema = z
  .object({
    export_id: z.string().min(8).max(64),
    region_code: RegionCodeSchema,
    exported_at_epoch_ms: z.number().int().min(0),
    exported_by_admin_id: z.string().min(3).max(64),
    record_count: z.number().int().min(0),
    payload_size_bytes: z.number().int().min(0),
    records: z.array(SanitizedExceptionRecordSchema),
  })
  .strict();
export type SanitizedLogExport = z.infer<typeof SanitizedLogExportSchema>;

// ============================================================================
// 6. Authoritative OpenAPI v1 Response Schemas
// ============================================================================

export const AdminErrorPayloadSchema = z
  .object({
    error_code: AdminErrorCodeSchema,
    message: z.string(),
    trace_id: z.string(),
  })
  .strict();
export type AdminErrorPayload = z.infer<typeof AdminErrorPayloadSchema>;

export const ActionAckResponseSchema = z
  .object({
    acknowledged: z.boolean(),
    audit_id: z.string(),
    applied_at_epoch_ms: z.number().int(),
  })
  .strict();
export type ActionAckResponse = z.infer<typeof ActionAckResponseSchema>;

export const AdminSessionProfileSchema = z
  .object({
    admin_id: z.string(),
    display_name: z.string(),
    bound_region: RegionCodeSchema,
    roles: z.array(AdminRoleSchema).min(1),
    mfa_verified: z.boolean(),
    idle_timeout_min: z.number().int().min(1),
  })
  .strict();
export type AdminSessionProfile = z.infer<typeof AdminSessionProfileSchema>;

export const SloSummaryResponseSchema = z
  .object({
    region_code: RegionCodeSchema,
    window_min: z.number().int(),
    current_qps: z.number(),
    active_sse_streams: z.number().int(),
    ttfa_same_lang_cold_p95_ms: z.number(),
    ttfa_cross_lang_cold_p95_ms: z.number(),
    ttfa_cache_hit_p95_ms: z.number(),
    audio_playback_stall_ratio: z.number(),
    hedged_failover_switch_p95_ms: z.number(),
    p0_counters: z
      .object({
        client_sha256_verify_fail_total: z.number().int().min(0),
        private_cache_cross_access_total: z.number().int().min(0),
        third_party_cookie_egress_total: z.number().int().min(0),
        zdr_real_uid_leak_total: z.number().int().min(0),
        adjacent_speaker_voice_collision_total: z.number().int().min(0),
      })
      .strict(),
  })
  .strict();
export type SloSummaryResponse = z.infer<typeof SloSummaryResponseSchema>;

export const AiGuardMetricsResponseSchema = z
  .object({
    window_min: z.number().int(),
    tier_1_share_pct: z.number(),
    tier_2_share_pct: z.number(),
    tier_3_share_pct: z.number(),
    tier_3_original_audio_block_rate: z.number(),
    hallucinated_unit_drop_rate: z.number(),
    lineage_degraded_flatten_rate: z.number(),
    polarity_check_retry_rate: z.number(),
    polarity_check_block_rate: z.number(),
    transition_template_fallback_rate: z.number(),
    compliance_audit_abort_rate: z.number(),
  })
  .strict();
export type AiGuardMetricsResponse = z.infer<typeof AiGuardMetricsResponseSchema>;

export const IngestionDomainHealthItemSchema = z
  .object({
    source_domain: z.string().regex(/^[a-z0-9.-]+$/),
    grab_success_rate: z.number(),
    timeout_rate: z.number(),
    lineage_degraded_rate: z.number(),
    anomaly_alert: z.boolean(),
  })
  .strict();
export type IngestionDomainHealthItem = z.infer<typeof IngestionDomainHealthItemSchema>;

export const IngestionHealthResponseSchema = z
  .object({
    window_min: z.number().int(),
    domains: z.array(IngestionDomainHealthItemSchema),
  })
  .strict();
export type IngestionHealthResponse = z.infer<typeof IngestionHealthResponseSchema>;

export const ProviderAndCacheStatusResponseSchema = z
  .object({
    cloud_degrade_active: z.boolean(),
    tts_routes: z.array(
      z
        .object({
          provider_name: z.string(),
          route_role: TtsRouteRoleSchema,
          circuit_open: z.boolean(),
          first_byte_p95_ms: z.number(),
          error_rate: z.number(),
          hedge_trigger_rate: z.number(),
        })
        .strict(),
    ),
    public_cache: z
      .object({
        hit_rate_pct: z.number(),
        target_hit_rate_pct: z.number(),
        storage_used_bytes: z.number().int(),
        lufs_archive_backlog_count: z.number().int(),
      })
      .strict(),
    private_cache: z
      .object({
        active_encrypted_objects: z.number().int(),
        ttl_destruction_compliance_pct: z.number(),
      })
      .strict(),
  })
  .strict();
export type ProviderAndCacheStatusResponse = z.infer<typeof ProviderAndCacheStatusResponseSchema>;

export const OperationsOverviewResponseSchema = z
  .object({
    active_sse_streams: z.number().int(),
    new_registered_accounts: z.number().int(),
    dau_devices: z.number().int(),
    wau_devices: z.number().int(),
    mau_devices: z.number().int(),
    tier_counts: z
      .object({
        free_accounts: z.number().int(),
        plus_accounts: z.number().int(),
        pro_accounts: z.number().int(),
      })
      .strict(),
    free_to_paid_conversion_pct: z.number(),
    renewal_rate_pct: z.number(),
    churn_rate_pct: z.number(),
    quota_402_blocks: z.number().int(),
    quota_handover_events: z.number().int(),
    post_exhaustion_upgrade_24h_pct: z.number(),
    financial_fields_visible: z.boolean(),
    net_subscription_revenue: z.number().nullable(),
  })
  .strict();
export type OperationsOverviewResponse = z.infer<typeof OperationsOverviewResponseSchema>;

export const ComputeCostReportResponseSchema = z
  .object({
    input_tokens_total: z.number().int(),
    output_tokens_total: z.number().int(),
    tts_primary_chars_total: z.number().int(),
    tts_hedged_extra_chars_total: z.number().int(),
    synthesized_standard_sec_total: z.number().int(),
    public_cache_saved_sec_total: z.number().int(),
    financial_fields_visible: z.boolean(),
    estimated_total_cost: z.number().nullable(),
    estimated_hedged_extra_cost: z.number().nullable(),
    estimated_cache_saved_cost: z.number().nullable(),
    cost_to_revenue_ratio_pct: z.number().nullable(),
    cost_warn_threshold_pct: z.number().nullable(),
    cost_warn_triggered: z.boolean(),
    stage_breakdown: z.array(
      z
        .object({
          llm_stage: LlmPipelineStageSchema,
          input_tokens: z.number().int(),
          output_tokens: z.number().int(),
        })
        .strict(),
    ),
  })
  .strict();
export type ComputeCostReportResponse = z.infer<typeof ComputeCostReportResponseSchema>;

export const ProviderRateCardSchema = z
  .object({
    rate_card_id: z.string(),
    provider_kind: z.enum(["LLM", "TTS"]),
    provider_name: z.string(),
    currency_code: z.string(),
    input_per_1k_tokens_cost: z.number(),
    output_per_1k_tokens_cost: z.number(),
    synth_per_10k_chars_cost: z.number(),
    effective_from_epoch_ms: z.number().int(),
  })
  .strict();
export type ProviderRateCard = z.infer<typeof ProviderRateCardSchema>;

export const StaticSamplePostItemSchema = z
  .object({
    sample_id: z.string(),
    title: z.string(),
    language_code: z.string(),
    manifest_url: z.string().url(),
    package_sha256: Sha256HexSchema,
    package_size_bytes: z.number().int(),
    is_published: z.boolean(),
    completion_rate_pct: z.number(),
    signup_conversion_pct: z.number(),
  })
  .strict();
export type StaticSamplePostItem = z.infer<typeof StaticSamplePostItemSchema>;

export const ProductBehaviorInsightsResponseSchema = z
  .object({
    overall_completion_rate_pct: z.number(),
    target_completion_rate_pct: z.number(),
    post_body_early_skip_pct: z.number(),
    comment_mid_skip_pct: z.number(),
    rewind_trigger_rate_pct: z.number(),
    offline_fallback_play_pct: z.number(),
    density_distribution: z
      .object({
        brief_pct: z.number(),
        standard_pct: z.number(),
        deep_pct: z.number(),
      })
      .strict(),
    director_mode_distribution: z.array(
      z
        .object({
          director_mode: DirectorModeSchema,
          share_pct: z.number(),
          completion_rate_pct: z.number(),
        })
        .strict(),
    ),
  })
  .strict();
export type ProductBehaviorInsightsResponse = z.infer<typeof ProductBehaviorInsightsResponseSchema>;

export const RuntimeParamSnapshotMetaSchema = z
  .object({
    snapshot_id: z.string(),
    version_seq: z.number().int().min(1),
    params_sha256: z.string(),
    source_request_id: z.string(),
    activated_at_epoch_ms: z.number().int(),
  })
  .strict();
export type RuntimeParamSnapshotMeta = z.infer<typeof RuntimeParamSnapshotMetaSchema>;

export const AbExperimentItemSchema = z
  .object({
    experiment_id: z.string(),
    experiment_name: z.string(),
    experiment_status: ExperimentStatusSchema,
    layer_key: z.string(),
    traffic_allocation_pct: z.number(),
    control_completion_rate_pct: z.number(),
    treatment_completion_rate_pct: z.number(),
    control_ttfa_p95_ms: z.number(),
    treatment_ttfa_p95_ms: z.number(),
  })
  .strict();
export type AbExperimentItem = z.infer<typeof AbExperimentItemSchema>;

export const ChangeRequestItemSchema = z
  .object({
    request_id: z.string(),
    region_code: RegionCodeSchema,
    request_kind: ChangeRequestKindSchema,
    approval_status: ApprovalStatusSchema,
    proposed_by_admin_id: z.string(),
    proposed_by_role: AdminRoleSchema,
    before_payload: z.record(z.string(), z.unknown()),
    after_payload: z.record(z.string(), z.unknown()),
    schema_check_passed: z.boolean(),
    golden_gate_passed: z.boolean(),
    ticket_ref_id: z.string().nullable(),
    approved_by_admin_id: z.string().nullable(),
    review_comment: z.string().nullable(),
    created_at_epoch_ms: z.number().int(),
    reviewed_at_epoch_ms: z.number().int().nullable(),
  })
  .strict();
export type ChangeRequestItem = z.infer<typeof ChangeRequestItemSchema>;

export const AccountLedgerEventSchema = z
  .object({
    occurred_at_epoch_ms: z.number().int(),
    delta_standard_sec: z.number().int(),
    event_code: z.enum([
      "STREAM_SEGMENT_DEBIT",
      "CACHE_REPLAY_EXEMPT",
      "QUOTA_EXHAUSTED_HANDOVER",
      "ADMIN_COMPENSATION_CREDIT",
    ]),
    cache_hit_exempt: z.boolean(),
  })
  .strict();
export type AccountLedgerEvent = z.infer<typeof AccountLedgerEventSchema>;

export const SanitizedAccountSupportViewSchema = z
  .object({
    masked_account_id: z.string(),
    home_region: RegionCodeSchema,
    subscription_tier: SubscriptionTierSchema,
    subscription_expires_epoch_ms: z.number().int().nullable(),
    remaining_monthly_standard_sec: z.number().int().min(0),
    daily_fup_used_count: z.number().int().min(0),
    daily_fup_limit_count: z.number().int().min(1),
    recent_ledger_events: z.array(AccountLedgerEventSchema),
  })
  .strict();
export type SanitizedAccountSupportView = z.infer<typeof SanitizedAccountSupportViewSchema>;

export const ErasureTrackingJobItemSchema = z
  .object({
    job_id: z.string(),
    masked_account_ref: z.string(),
    job_status: ErasureJobStatusSchema,
    ledger_erased: z.boolean(),
    sessions_erased: z.boolean(),
    private_keys_shredded: z.boolean(),
    client_wipe_dispatched: z.boolean(),
    requested_at_epoch_ms: z.number().int(),
    sla_deadline_epoch_ms: z.number().int(),
    elapsed_min: z.number().int().min(0),
    completed_at_epoch_ms: z.number().int().nullable(),
  })
  .strict();
export type ErasureTrackingJobItem = z.infer<typeof ErasureTrackingJobItemSchema>;

export const AdminAuditLogEntrySchema = z
  .object({
    audit_id: z.string(),
    region_code: RegionCodeSchema,
    occurred_at_epoch_ms: z.number().int(),
    actor_admin_id: z.string(),
    actor_role: AdminRoleSchema,
    source_ip_masked: z.string(),
    action_kind: AuditActionKindSchema,
    target_resource_id: z.string(),
    approver_admin_id: z.string().nullable(),
  })
  .strict();
export type AdminAuditLogEntry = z.infer<typeof AdminAuditLogEntrySchema>;
