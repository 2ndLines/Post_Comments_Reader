export type RegionCode = "CN-Region" | "Global-Region";
export type CacheDomain = "PUBLIC" | "PRIVATE";
export type SubscriptionTier = "FREE" | "PLUS" | "PRO";
export type LanguageTier = "TIER_1" | "TIER_2" | "TIER_3";
export type UtteranceKind =
  | "HOST_TRANSITION"
  | "SAME_LANG_VERBATIM"
  | "CROSS_LANG_TRANSLATED"
  | "MEDIA_NOTICE";
export type DirectorMode =
  | "SOLO_RADIO"
  | "ROUNDTABLE"
  | "FIRESIDE"
  | "RAPID_FIRE"
  | "CROWDSOURCED_LIST";
export type DensityTier = "BRIEF" | "STANDARD" | "DEEP";
export type PerPostOverride = "AUTO" | "TRANSLATED_ONLY" | "ORIGINAL_AUDIO";
export type UnitKind = "POST_BODY" | "VIDEO_TRANSCRIPT" | "COMMENT";

export type AdminRole = "DEVOPS" | "PM" | "OPERATIONS" | "SUPPORT" | "APPROVER";

export type ChangeRequestKind =
  | "RUNTIME_PARAMS"
  | "PROVIDER_ROUTING"
  | "CLOUD_DEGRADE_SWITCH"
  | "STATIC_SAMPLE_POST"
  | "AB_EXPERIMENT"
  | "QUOTA_COMPENSATION";

export type ApprovalStatus = "DRAFT" | "PENDING_APPROVAL" | "APPROVED" | "REJECTED" | "ROLLED_BACK";

export type ExperimentStatus = "DRAFT" | "RUNNING" | "PAUSED" | "CONCLUDED";

export type LlmPipelineStage =
  | "POST_SUMMARY"
  | "COMMENT_SELECTION_AND_TRANSITION"
  | "CROSS_LANG_TRANSLATION"
  | "SANITY_POLARITY_CHECK";

export type TtsRouteRole = "PRIMARY" | "BACKUP_HEDGED";

export type CompensationReason =
  | "SYSTEM_FAULT_DEDUCTION"
  | "STORE_CALLBACK_DELAY"
  | "SLO_DEGRADATION_REDRESS";

export type ErasureJobStatus =
  | "QUEUED"
  | "IN_PROGRESS"
  | "RETRYING_SUBSTEP"
  | "SLA_BREACH_RISK"
  | "COMPLETED";

export type AuditActionKind =
  | "ADMIN_LOGIN"
  | "ADMIN_LOGOUT"
  | "CHANGE_REQUEST_SUBMIT"
  | "CHANGE_REQUEST_APPROVE"
  | "CHANGE_REQUEST_REJECT"
  | "CHANGE_REQUEST_ROLLBACK"
  | "EMERGENCY_TTS_CIRCUIT_BREAK"
  | "PUBLIC_CACHE_PURGE"
  | "SANITIZED_LOG_EXPORT"
  | "RATE_CARD_UPDATE"
  | "SINGLE_ACCOUNT_LOOKUP"
  | "ERASURE_SUBSTEP_RETRY";

export type AdminErrorCode =
  | "ADMIN_UNAUTHENTICATED"
  | "ADMIN_MFA_REQUIRED"
  | "ADMIN_SESSION_IDLE_EXPIRED"
  | "ADMIN_REGION_MISMATCH"
  | "ADMIN_RBAC_FORBIDDEN"
  | "MAKER_CHECKER_VIOLATION"
  | "SCHEMA_INVARIANT_VIOLATION"
  | "GOLDEN_GATE_REJECTED"
  | "COMPENSATION_CAP_EXCEEDED"
  | "EXPORT_LIMIT_EXCEEDED"
  | "EXACT_CREDENTIAL_REQUIRED"
  | "RESOURCE_NOT_FOUND";

export type PublicCachePurgeReason =
  | "LOUDNESS_OUT_OF_SPEC"
  | "CORRUPTED_FRAME"
  | "COMPLIANCE_TAKEDOWN";

export type EmergencyActionTarget = "PRIMARY_TTS_CIRCUIT_OPEN" | "CLOUD_FULL_DEGRADE_MODE";

export type ServiceComponentName = "backend-bff" | "backend-orchestrator";

export type LedgerEventCode =
  | "STREAM_SEGMENT_DEBIT"
  | "CACHE_REPLAY_EXEMPT"
  | "QUOTA_EXHAUSTED_HANDOVER"
  | "ADMIN_COMPENSATION_CREDIT";

export type NavGroupKey =
  | "nav.group.ops"
  | "nav.group.business"
  | "nav.group.product"
  | "nav.group.governance";

export type NavItemKey =
  | "nav.ops.slo_gates"
  | "nav.ops.ai_sanity"
  | "nav.ops.providers_cache"
  | "nav.ops.domain_health"
  | "nav.ops.sanitized_logs"
  | "nav.business.accounts_subs"
  | "nav.business.compute_margin"
  | "nav.business.quota_analytics"
  | "nav.business.preset_demos"
  | "nav.product.listening"
  | "nav.product.runtime_params"
  | "nav.product.ab_experiments"
  | "nav.governance.account_lookup"
  | "nav.governance.erasure_tracking"
  | "nav.governance.approvals"
  | "nav.governance.audit_logs";

export type NavRoutePath =
  | "/ops/slo-gates"
  | "/ops/ai-sanity"
  | "/ops/providers-cache"
  | "/ops/domain-health"
  | "/ops/sanitized-logs"
  | "/business/accounts-subscriptions"
  | "/business/compute-margin"
  | "/business/quota-analytics"
  | "/business/preset-demos"
  | "/product/listening-behavior"
  | "/product/runtime-params"
  | "/product/ab-experiments"
  | "/governance/account-lookup"
  | "/governance/erasure-tracking"
  | "/governance/approvals"
  | "/governance/audit-logs";

export type NavIconName =
  | "Activity"
  | "ShieldAlert"
  | "Network"
  | "GlobeLock"
  | "FileSearch"
  | "Users"
  | "Calculator"
  | "BarChart3"
  | "FileAudio"
  | "Headphones"
  | "SlidersHorizontal"
  | "FlaskConical"
  | "SearchCheck"
  | "Trash2"
  | "CheckCheck"
  | "ScrollText";

export interface SelectionParams {
  n_brief: number;
  n_min: number;
  n_max: number;
  n_deep: number;
}

export interface IngestionParams {
  n_pre_posts: number;
  c_batch_comments: number;
  n_redir_max: number;
  b_max_bytes: number;
  tau_lineage: number;
  ext_grab_timeout_ms: number;
}

export interface RerankerParams {
  w_u: number;
  w_d: number;
  w_s: number;
  w_t: number;
  l_sat: number;
  theta_brief: number;
  theta_junk: number;
  beta_op: number;
  beta_warn: number;
  t_half_hours: number;
}

export interface SynthesisParams {
  k_voice: number;
  eta_pub_target_pct: number;
  t_hedge_ms: number;
  t_tts_timeout_ms: number;
  t_utt_max_sec: number;
  t_sil_max_ms: number;
  t_priv_ttl_min: number;
  target_loudness_lufs: number;
  max_true_peak_dbtp: number;
  pause_turn_ms: number;
  pause_topic_ms: number;
  pause_narrative_ms: number;
}

export interface ClientLimitsParams {
  ext_ram_max_bytes: number;
  bg_ram_max_bytes: number;
  audio_lru_max_bytes: number;
  db_hwm_bytes: number;
  disk_total_max_bytes: number;
  unbookmarked_retention_days: number;
  audio_preload_buffer_sec: number;
  prev_guard_sec: number;
  rewind_step_sec: number;
}

export interface CommercialParams {
  q_free_standard_sec: number;
  q_plus_standard_sec: number;
  q_pro_standard_sec: number;
  p_plus_usd: number;
  p_pro_usd: number;
  r_daily_fup: number;
}

export interface RuntimeParams {
  selection: SelectionParams;
  ingestion: IngestionParams;
  reranker: RerankerParams;
  synthesis: SynthesisParams;
  client_limits: ClientLimitsParams;
  commercial: CommercialParams;
}

export type RuntimeParamGroupKey = keyof RuntimeParams;

export interface AdminGovernanceThresholds {
  readonly t_admin_idle_min: number;
  readonly w_ops_audit_days: number;
  readonly n_log_exp_max: number;
  readonly b_log_exp_bytes: number;
  readonly theta_cost_warn: number;
  readonly alpha_exp_max: number;
  readonly q_comp_max_sec: number;
}

export interface AdminBearerTokenPayload {
  readonly admin_id: string;
  readonly display_name: string;
  readonly bound_region: RegionCode;
  readonly roles: readonly AdminRole[];
  readonly mfa_verified: boolean;
  readonly last_active_epoch_ms: number;
}

export interface AdminSessionProfile {
  readonly admin_id: string;
  readonly display_name: string;
  readonly bound_region: RegionCode;
  readonly roles: readonly AdminRole[];
  readonly mfa_verified: boolean;
  readonly idle_timeout_min: number;
}

export interface AdminLoginRequest {
  readonly admin_id: string;
  readonly password: string;
  readonly mfa_code: string;
}

export interface AdminLoginResponse {
  readonly access_token: string;
  readonly csrf_token: string;
  readonly expires_at_epoch_ms: number;
  readonly profile: AdminSessionProfile;
}

export interface AdminErrorPayload {
  readonly error_code: AdminErrorCode;
  readonly message: string;
  readonly trace_id: string;
}

export interface ActionAckResponse {
  readonly acknowledged: boolean;
  readonly audit_id: string;
  readonly applied_at_epoch_ms: number;
}

export interface P0ZeroToleranceCounters {
  readonly client_sha256_verify_fail_total: number;
  readonly private_cache_cross_access_total: number;
  readonly third_party_cookie_egress_total: number;
  readonly zdr_real_uid_leak_total: number;
  readonly adjacent_speaker_voice_collision_total: number;
}

export type P0CounterKey = keyof P0ZeroToleranceCounters;

export interface SloSummaryResponse {
  readonly region_code: RegionCode;
  readonly window_min: number;
  readonly current_qps: number;
  readonly active_sse_streams: number;
  readonly ttfa_same_lang_cold_p95_ms: number;
  readonly ttfa_cross_lang_cold_p95_ms: number;
  readonly ttfa_cache_hit_p95_ms: number;
  readonly audio_playback_stall_ratio: number;
  readonly hedged_failover_switch_p95_ms: number;
  readonly p0_counters: P0ZeroToleranceCounters;
}

export interface AiGuardMetricsResponse {
  readonly window_min: number;
  readonly tier_1_share_pct: number;
  readonly tier_2_share_pct: number;
  readonly tier_3_share_pct: number;
  readonly tier_3_original_audio_block_rate: number;
  readonly hallucinated_unit_drop_rate: number;
  readonly lineage_degraded_flatten_rate: number;
  readonly polarity_check_retry_rate: number;
  readonly polarity_check_block_rate: number;
  readonly transition_template_fallback_rate: number;
  readonly compliance_audit_abort_rate: number;
}

export interface DomainHealthItem {
  readonly source_domain: string;
  readonly grab_success_rate: number;
  readonly timeout_rate: number;
  readonly lineage_degraded_rate: number;
  readonly anomaly_alert: boolean;
}

export interface IngestionHealthResponse {
  readonly window_min: number;
  readonly domains: readonly DomainHealthItem[];
}

export interface TtsRouteStatusItem {
  readonly provider_name: string;
  readonly route_role: TtsRouteRole;
  readonly circuit_open: boolean;
  readonly first_byte_p95_ms: number;
  readonly error_rate: number;
  readonly hedge_trigger_rate: number;
}

export interface PublicCacheStatus {
  readonly hit_rate_pct: number;
  readonly target_hit_rate_pct: number;
  readonly storage_used_bytes: number;
  readonly lufs_archive_backlog_count: number;
}

export interface PrivateCacheStatus {
  readonly active_encrypted_objects: number;
  readonly ttl_destruction_compliance_pct: number;
}

export interface ProviderAndCacheStatusResponse {
  readonly cloud_degrade_active: boolean;
  readonly tts_routes: readonly TtsRouteStatusItem[];
  readonly public_cache: PublicCacheStatus;
  readonly private_cache: PrivateCacheStatus;
}

export interface EmergencyCircuitBreakRequest {
  readonly action_target: EmergencyActionTarget;
  readonly enable_flag: boolean;
  readonly incident_reason: string;
}

export interface PublicCachePurgeRequest {
  readonly content_sha256: string;
  readonly reason_code: PublicCachePurgeReason;
}

export interface SanitizedStackFrame {
  readonly module_file: string;
  readonly line_number: number;
  readonly symbol_name: string;
}

export interface SanitizedExceptionRecord {
  readonly event_id: string;
  readonly occurred_at_epoch_ms: number;
  readonly region_code: RegionCode;
  readonly service_name: ServiceComponentName;
  readonly service_version: string;
  readonly ephemeral_task_id: string;
  readonly error_code: string;
  readonly status_code: number;
  readonly elapsed_ms: number;
  readonly stack_frames: readonly SanitizedStackFrame[];
}

export interface SanitizedLogSearchQuery {
  readonly start_epoch_ms: number;
  readonly end_epoch_ms: number;
  readonly service_name?: ServiceComponentName;
  readonly error_code?: string;
  readonly ephemeral_task_id?: string;
}

export interface SanitizedLogExportRequest {
  readonly start_epoch_ms: number;
  readonly end_epoch_ms: number;
  readonly service_name?: ServiceComponentName;
  readonly error_code?: string;
}

export interface SanitizedExceptionLogExport {
  readonly export_id: string;
  readonly region_code: RegionCode;
  readonly exported_at_epoch_ms: number;
  readonly exported_by_admin_id: string;
  readonly record_count: number;
  readonly payload_size_bytes: number;
  readonly records: readonly SanitizedExceptionRecord[];
}

export interface OperationsOverviewResponse {
  readonly active_sse_streams: number;
  readonly new_registered_accounts: number;
  readonly dau_devices: number;
  readonly wau_devices: number;
  readonly mau_devices: number;
  readonly tier_counts: {
    readonly free_accounts: number;
    readonly plus_accounts: number;
    readonly pro_accounts: number;
  };
  readonly free_to_paid_conversion_pct: number;
  readonly renewal_rate_pct: number;
  readonly churn_rate_pct: number;
  readonly quota_402_blocks: number;
  readonly quota_handover_events: number;
  readonly post_exhaustion_upgrade_24h_pct: number;
  readonly financial_fields_visible: boolean;
  readonly net_subscription_revenue: number | null;
}

export interface LlmStageTokenBreakdown {
  readonly llm_stage: LlmPipelineStage;
  readonly input_tokens: number;
  readonly output_tokens: number;
}

export interface ComputeCostReportResponse {
  readonly input_tokens_total: number;
  readonly output_tokens_total: number;
  readonly tts_primary_chars_total: number;
  readonly tts_hedged_extra_chars_total: number;
  readonly synthesized_standard_sec_total: number;
  readonly public_cache_saved_sec_total: number;
  readonly financial_fields_visible: boolean;
  readonly estimated_total_cost: number | null;
  readonly estimated_hedged_extra_cost: number | null;
  readonly estimated_cache_saved_cost: number | null;
  readonly cost_to_revenue_ratio_pct: number | null;
  readonly cost_warn_threshold_pct: number | null;
  readonly cost_warn_triggered: boolean;
  readonly stage_breakdown: readonly LlmStageTokenBreakdown[];
}

export interface ProviderRateCard {
  readonly rate_card_id: string;
  readonly provider_kind: "LLM" | "TTS";
  readonly provider_name: string;
  readonly currency_code: string;
  readonly input_per_1k_tokens_cost: number;
  readonly output_per_1k_tokens_cost: number;
  readonly synth_per_10k_chars_cost: number;
  readonly effective_from_epoch_ms: number;
}

export interface UpsertRateCardRequest {
  readonly provider_kind: "LLM" | "TTS";
  readonly provider_name: string;
  readonly currency_code: string;
  readonly input_per_1k_tokens_cost: number;
  readonly output_per_1k_tokens_cost: number;
  readonly synth_per_10k_chars_cost: number;
}

export interface StaticSamplePostItem {
  readonly sample_id: string;
  readonly title: string;
  readonly language_code: string;
  readonly manifest_url: string;
  readonly package_sha256: string;
  readonly package_size_bytes: number;
  readonly is_published: boolean;
  readonly completion_rate_pct: number;
  readonly signup_conversion_pct: number;
}

export interface DirectorModeDistributionItem {
  readonly director_mode: DirectorMode;
  readonly share_pct: number;
  readonly completion_rate_pct: number;
}

export interface ProductBehaviorInsightsResponse {
  readonly overall_completion_rate_pct: number;
  readonly target_completion_rate_pct: number;
  readonly post_body_early_skip_pct: number;
  readonly comment_mid_skip_pct: number;
  readonly rewind_trigger_rate_pct: number;
  readonly offline_fallback_play_pct: number;
  readonly density_distribution: {
    readonly brief_pct: number;
    readonly standard_pct: number;
    readonly deep_pct: number;
  };
  readonly director_mode_distribution: readonly DirectorModeDistributionItem[];
}

export interface RuntimeParamSnapshotMeta {
  readonly snapshot_id: string;
  readonly version_seq: number;
  readonly params_sha256: string;
  readonly source_request_id: string;
  readonly activated_at_epoch_ms: number;
}

export interface RuntimeParamsResponse {
  readonly active_version_seq: number;
  readonly active_params: RuntimeParams;
  readonly history: readonly RuntimeParamSnapshotMeta[];
}

export interface AbExperimentItem {
  readonly experiment_id: string;
  readonly experiment_name: string;
  readonly experiment_status: ExperimentStatus;
  readonly layer_key: string;
  readonly traffic_allocation_pct: number;
  readonly control_completion_rate_pct: number;
  readonly treatment_completion_rate_pct: number;
  readonly control_ttfa_p95_ms: number;
  readonly treatment_ttfa_p95_ms: number;
}

export interface SubmitChangeRequestPayload {
  readonly request_kind: ChangeRequestKind;
  readonly ticket_ref_id?: string;
  readonly after_payload: RuntimeParams | Record<string, unknown>;
}

export interface ChangeRequestItem {
  readonly request_id: string;
  readonly region_code: RegionCode;
  readonly request_kind: ChangeRequestKind;
  readonly approval_status: ApprovalStatus;
  readonly proposed_by_admin_id: string;
  readonly proposed_by_role: AdminRole;
  readonly before_payload: Record<string, unknown>;
  readonly after_payload: Record<string, unknown>;
  readonly schema_check_passed: boolean;
  readonly golden_gate_passed: boolean;
  readonly ticket_ref_id?: string | null;
  readonly approved_by_admin_id?: string | null;
  readonly review_comment?: string | null;
  readonly created_at_epoch_ms: number;
  readonly reviewed_at_epoch_ms?: number | null;
}

export interface AccountLookupRequest {
  readonly ticket_ref_id: string;
  readonly exact_masked_account_id?: string;
  readonly store_transaction_id?: string;
}

export interface AccountLedgerEventItem {
  readonly occurred_at_epoch_ms: number;
  readonly delta_standard_sec: number;
  readonly event_code: LedgerEventCode;
  readonly cache_hit_exempt: boolean;
}

export interface SanitizedAccountSupportView {
  readonly masked_account_id: string;
  readonly home_region: RegionCode;
  readonly subscription_tier: SubscriptionTier;
  readonly subscription_expires_epoch_ms: number | null;
  readonly remaining_monthly_standard_sec: number;
  readonly daily_fup_used_count: number;
  readonly daily_fup_limit_count: number;
  readonly recent_ledger_events: readonly AccountLedgerEventItem[];
}

export interface ErasureTrackingJobItem {
  readonly job_id: string;
  readonly masked_account_ref: string;
  readonly job_status: ErasureJobStatus;
  readonly ledger_erased: boolean;
  readonly sessions_erased: boolean;
  readonly private_keys_shredded: boolean;
  readonly client_wipe_dispatched: boolean;
  readonly requested_at_epoch_ms: number;
  readonly sla_deadline_epoch_ms: number;
  readonly elapsed_min: number;
  readonly completed_at_epoch_ms?: number | null;
}

export interface AdminAuditLogEntry {
  readonly audit_id: string;
  readonly region_code: RegionCode;
  readonly occurred_at_epoch_ms: number;
  readonly actor_admin_id: string;
  readonly actor_role: AdminRole;
  readonly source_ip_masked: string;
  readonly action_kind: AuditActionKind;
  readonly target_resource_id: string;
  readonly approver_admin_id?: string | null;
}

export type RecommendedMediaKind = "NONE" | "IMAGE" | "VIDEO";
export type RecommendedFeedStatus = "DRAFT" | "PUBLISHED" | "ARCHIVED";

export interface RecommendedFeedCard {
  readonly post_id: string;
  readonly title: string;
  readonly source_domain: string;
  readonly source_url: string;
  readonly excerpt: string;
  readonly media_kind: RecommendedMediaKind;
  readonly is_sample: boolean;
  readonly is_favorite: boolean;
  readonly detected_source_lang: string;
}

export interface RecommendedWarmupSlice {
  readonly utterance_id: string;
  readonly unit_id: string;
  readonly unit_kind: UnitKind;
  readonly detected_lang?: string;
  readonly provider_used?: string;
  readonly char_count?: number;
  readonly truncated?: boolean;
  readonly voice_slot: string;
  readonly cache_key: string;
  readonly preview_url: string;
  readonly duration_ms: number;
  readonly cache_hit: boolean;
}

export interface RecommendedAudioWarmupState {
  readonly status: "NOT_WARMED" | "WARMED";
  readonly warmed_at_ms: number | null;
  readonly target_lang: string | null;
  readonly max_chars?: number;
  readonly char_count?: number;
  readonly truncated?: boolean;
  readonly slice_count: number;
  readonly total_duration_ms: number;
  readonly cache_keys: readonly string[];
  readonly preview_slices: readonly RecommendedWarmupSlice[];
}

export interface RecommendedCanonicalUnit {
  readonly unit_id: string;
  readonly unit_kind: UnitKind;
  readonly author_id: string;
  readonly is_anonymous: boolean;
  readonly parent_id: string | null;
  readonly clean_text: string;
  readonly text_sha256: string;
  readonly published_offset_hours: number;
}

export interface RecommendedSummaryMeta {
  readonly source: "llm" | "manual" | "fallback_excerpt";
  readonly provider_id: string | null;
  readonly model_id: string | null;
  readonly route_reason: string | null;
  readonly fallback_used: boolean;
  readonly generated_at_ms: number | null;
}

export interface RecommendedFeedAdminSummary {
  readonly post_id: string;
  readonly region: RegionCode;
  readonly status: RecommendedFeedStatus;
  readonly sort_order: number;
  readonly is_sample: boolean;
  readonly publish_at_ms: number | null;
  readonly expire_at_ms: number | null;
  readonly takedown_reason: string | null;
  readonly card: RecommendedFeedCard;
  readonly unit_languages?: Readonly<Record<string, string>>;
  readonly unit_count: number;
  readonly post_body_count: number;
  readonly comment_count: number;
  readonly audio_warmup: RecommendedAudioWarmupState;
  readonly summary_meta?: RecommendedSummaryMeta;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
  readonly updated_by: string;
}

export interface RecommendedFeedRecordDetail {
  readonly post_id: string;
  readonly region: RegionCode;
  readonly status: RecommendedFeedStatus;
  readonly sort_order: number;
  readonly is_sample: boolean;
  readonly publish_at_ms: number | null;
  readonly expire_at_ms: number | null;
  readonly takedown_reason: string | null;
  readonly card: RecommendedFeedCard;
  readonly canonical: {
    readonly post_id: string;
    readonly source_url: string;
    readonly source_domain: string;
    readonly client_cache_domain: CacheDomain;
    readonly detected_source_lang: string;
    readonly units: readonly RecommendedCanonicalUnit[];
  };
  readonly unit_languages?: Readonly<Record<string, string>>;
  readonly audio_warmup: RecommendedAudioWarmupState;
  readonly summary_meta?: RecommendedSummaryMeta;
  readonly created_at_ms: number;
  readonly updated_at_ms: number;
  readonly updated_by: string;
}

export interface RecommendedFeedListResponse {
  readonly items: readonly RecommendedFeedAdminSummary[];
  readonly summary: {
    readonly total_count: number;
    readonly published_count: number;
    readonly draft_count: number;
    readonly archived_count: number;
    readonly warmed_count: number;
    readonly sample_pinned_post_id: string | null;
    readonly default_warmup_max_chars?: number;
  };
}

export type RecommendedFeedImportRequest =
  | {
      readonly mode: "url";
      readonly region?: RegionCode;
      readonly source_url: string;
      readonly title?: string;
      readonly excerpt?: string;
      readonly media_kind?: RecommendedMediaKind;
      readonly detected_source_lang?: string;
      readonly auto_summarize?: boolean;
      readonly summary_lang?: string;
      readonly sort_order?: number;
    }
  | {
      readonly mode: "structured";
      readonly region?: RegionCode;
      readonly post_id?: string;
      readonly title: string;
      readonly source_url?: string;
      readonly excerpt?: string;
      readonly media_kind?: RecommendedMediaKind;
      readonly detected_source_lang?: string;
      readonly auto_summarize?: boolean;
      readonly summary_lang?: string;
      readonly sort_order?: number;
      readonly units: readonly {
        readonly unit_kind: UnitKind;
        readonly author_id: string;
        readonly parent_id?: string | null;
        readonly clean_text: string;
      }[];
    };

export interface RecommendedFeedUpdateRequest {
  readonly title?: string;
  readonly excerpt?: string;
  readonly media_kind?: RecommendedMediaKind;
  readonly detected_source_lang?: string;
  readonly sort_order?: number;
  readonly status?: RecommendedFeedStatus;
  readonly publish_at_ms?: number | null;
  readonly expire_at_ms?: number | null;
}

export interface RecommendedFeedTakedownResponse {
  readonly item: RecommendedFeedRecordDetail;
  readonly purged_cache_keys: readonly string[];
  readonly removed_cache_entries: number;
  readonly freed_bytes: number;
}

export const ADMIN_API_ROUTES = {
  authLogin: "/admin/v1/auth/login",
  authLogout: "/admin/v1/auth/logout",
  sessionMe: "/admin/v1/session/me",
  sloSummary: "/admin/v1/observability/slo-summary",
  aiGuardMetrics: "/admin/v1/observability/ai-guard-metrics",
  ingestionHealth: "/admin/v1/observability/ingestion-health",
  providersStatus: "/admin/v1/ops/providers/status",
  emergencyCircuitBreak: "/admin/v1/ops/providers/emergency-circuit-break",
  publicCachePurge: "/admin/v1/ops/public-cache/purge",
  logsSearch: "/admin/v1/ops/logs/search",
  logsExport: "/admin/v1/ops/logs/export",
  operationsOverview: "/admin/v1/operations/overview",
  computeCosts: "/admin/v1/operations/compute-costs",
  rateCards: "/admin/v1/operations/rate-cards",
  samplePosts: "/admin/v1/operations/sample-posts",
  recommendedFeed: "/admin/v1/operations/recommended-feed",
  recommendedFeedPost: (postId: string) =>
    `/admin/v1/operations/recommended-feed/${encodeURIComponent(postId)}`,
  recommendedFeedImport: "/admin/v1/operations/recommended-feed/import",
  recommendedFeedUpdate: (postId: string) =>
    `/admin/v1/operations/recommended-feed/${encodeURIComponent(postId)}/update`,
  recommendedFeedWarmup: (postId: string) =>
    `/admin/v1/operations/recommended-feed/${encodeURIComponent(postId)}/warmup`,
  recommendedFeedSummarize: (postId: string) =>
    `/admin/v1/operations/recommended-feed/${encodeURIComponent(postId)}/summarize`,
  recommendedFeedTakedown: (postId: string) =>
    `/admin/v1/operations/recommended-feed/${encodeURIComponent(postId)}/takedown`,
  recommendedFeedDelete: (postId: string) =>
    `/admin/v1/operations/recommended-feed/${encodeURIComponent(postId)}/delete`,
  recommendedFeedAudio: (cacheKey: string) =>
    `/admin/v1/operations/recommended-feed/audio/${encodeURIComponent(cacheKey)}`,
  behaviorInsights: "/admin/v1/product/behavior-insights",
  runtimeParams: "/admin/v1/product/runtime-params",
  abExperiments: "/admin/v1/product/ab-experiments",
  changeRequests: "/admin/v1/governance/change-requests",
  approveChangeRequest: (requestId: string) =>
    `/admin/v1/governance/change-requests/${encodeURIComponent(requestId)}/approve`,
  rejectChangeRequest: (requestId: string) =>
    `/admin/v1/governance/change-requests/${encodeURIComponent(requestId)}/reject`,
  supportAccountLookup: "/admin/v1/support/account-lookup",
  erasureJobs: "/admin/v1/compliance/erasure-jobs",
  retryErasureJob: (jobId: string) =>
    `/admin/v1/compliance/erasure-jobs/${encodeURIComponent(jobId)}/retry`,
  auditLogs: "/admin/v1/audit/logs",
} as const;
