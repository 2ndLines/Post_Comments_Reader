import type {
  AdminComputeCostReport,
  AdminIncident,
  AdminRole,
  AdminSessionProfile,
  ConfigReleaseState,
  IncidentSeverity,
  PublicCacheDenylistEntry,
  QuotaLedgerEntry,
  RecommendedFeedItem,
  RegionCode,
  RuntimeFlagState,
  SupportAccountSummary,
} from "@pcr/contracts";

export interface AdminAlertRecord {
  readonly alert_id: string;
  readonly region_code: RegionCode;
  readonly severity: IncidentSeverity;
  readonly title: string;
  readonly channel_status: "DELIVERED" | "ESCALATED" | "ACKED";
  readonly ack_sla_sec: number;
  readonly elapsed_sec: number;
  readonly escalation_target: string;
}

export interface ComplianceModerationRecord {
  readonly record_id: string;
  readonly region_code: "CN-Region";
  readonly category: string;
  readonly content_sha256: string;
  readonly decision: string;
  readonly created_at_epoch_ms: number;
}

export interface AdminAuditRecordView {
  readonly audit_id: string;
  readonly admin_id: string;
  readonly active_role: AdminRole;
  readonly action: string;
  readonly target_type: string;
  readonly subject_ref: string | null;
  readonly reason: string;
  readonly before_summary: Record<string, unknown> | null;
  readonly after_summary: Record<string, unknown> | null;
  readonly trace_id: string;
  readonly created_at_epoch_ms: number;
}

export interface ConfigReleaseBundleView extends ConfigReleaseState {
  readonly signing_key_id: string;
  readonly bundle_sha256: string;
  readonly ed25519_verified: boolean;
  readonly gate_attestation_verified: boolean;
  readonly unified_diff_yaml: string;
}

export function isFinancialVisible(activeRole: AdminRole): boolean {
  return activeRole === "owner";
}

export const SAMPLE_BASE_EPOCH_MS = 1_760_000_000_000;

export const INITIAL_ADMIN_SESSION: AdminSessionProfile = {
  admin_id: "adm_solo_operator_01",
  display_name: "主运维管理员",
  bound_region: "CN-Region",
  assigned_roles: ["viewer", "ops", "compliance", "owner"],
  active_role: "viewer",
  reauth_valid_until_epoch_ms: null,
  idle_timeout_sec: 1800,
};

export const SAMPLE_COMPUTE_COST_BY_REGION: Readonly<Record<RegionCode, AdminComputeCostReport>> = {
  "CN-Region": {
    region_code: "CN-Region",
    window_hours: 24,
    financial_fields_visible: true,
    llm_input_tokens_total: 4_820_000,
    llm_output_tokens_total: 1_190_000,
    tts_primary_chars_total: 3_640_000,
    tts_hedged_extra_chars_total: 118_400,
    tts_hedged_extra_cost: {
      amount_micros: 2_485_000,
      currency: "CNY",
      extra_chars: 118_400,
    },
  },
  "Global-Region": {
    region_code: "Global-Region",
    window_hours: 24,
    financial_fields_visible: true,
    llm_input_tokens_total: 2_910_000,
    llm_output_tokens_total: 745_000,
    tts_primary_chars_total: 2_180_000,
    tts_hedged_extra_chars_total: 64_200,
    tts_hedged_extra_cost: {
      amount_micros: 1_340_500,
      currency: "USD",
      extra_chars: 64_200,
    },
  },
};

export const SAMPLE_ACCOUNTS: readonly SupportAccountSummary[] = [
  {
    masked_account_id: "acct_cn_8f2a9c",
    support_code: "SUP-CN-904218",
    home_region: "CN-Region",
    tier_code: "PLUS",
    remaining_mc: 185_400,
    daily_calls_used: 14,
    last_error_code: null,
    erased: false,
  },
  {
    masked_account_id: "acct_cn_4d1b7e",
    support_code: "SUP-CN-331802",
    home_region: "CN-Region",
    tier_code: "FREE",
    remaining_mc: 0,
    daily_calls_used: 8,
    last_error_code: "QUOTA_EXHAUSTED",
    erased: false,
  },
  {
    masked_account_id: "acct_gl_7c3e20",
    support_code: "SUP-GL-552019",
    home_region: "Global-Region",
    tier_code: "PRO",
    remaining_mc: 620_000,
    daily_calls_used: 29,
    last_error_code: null,
    erased: false,
  },
];

export const SAMPLE_QUOTA_LEDGER: readonly QuotaLedgerEntry[] = [
  {
    ledger_id: "ldg_001",
    account_scope_hash: "a".repeat(64),
    region_code: "CN-Region",
    stage: "tts",
    delta_mc: -1_850,
    balance_after_mc: 185_400,
    vendor_cost_micros: 120_000,
    caller_source: "client_stream_tts",
    created_at_epoch_ms: SAMPLE_BASE_EPOCH_MS - 300_000,
  },
  {
    ledger_id: "ldg_002",
    account_scope_hash: "b".repeat(64),
    region_code: "CN-Region",
    stage: "compensation",
    delta_mc: 10_000,
    balance_after_mc: 42_500,
    vendor_cost_micros: 0,
    caller_source: "client_stream_plan",
    created_at_epoch_ms: SAMPLE_BASE_EPOCH_MS - 1_200_000,
  },
  {
    ledger_id: "ldg_003",
    account_scope_hash: "c".repeat(64),
    region_code: "Global-Region",
    stage: "cache_hit",
    delta_mc: -1_200,
    balance_after_mc: 620_000,
    vendor_cost_micros: 0,
    caller_source: "client_stream_tts",
    created_at_epoch_ms: SAMPLE_BASE_EPOCH_MS - 1_800_000,
  },
];

export const SAMPLE_RECOMMENDED_FEED: readonly RecommendedFeedItem[] = [
  {
    post_id: "pub_post_2026_001",
    region_code: "CN-Region",
    title: "家用净水器 RO 滤芯实测对比与维护周期记录",
    source_domain: "community.example.cn",
    target_lang: "zh-CN",
    estimated_duration_sec: 195,
    warmed_audio_ready: true,
    published: true,
  },
  {
    post_id: "pub_post_2026_002",
    region_code: "CN-Region",
    title: "开源终端模拟器渲染管线架构演进讨论",
    source_domain: "forum.example.org",
    target_lang: "zh-CN",
    estimated_duration_sec: 260,
    warmed_audio_ready: false,
    published: false,
  },
  {
    post_id: "pub_post_2026_003",
    region_code: "Global-Region",
    title: "Mechanical keyboard switch acoustics measurement methodology",
    source_domain: "discussions.example.com",
    target_lang: "en-US",
    estimated_duration_sec: 220,
    warmed_audio_ready: true,
    published: true,
  },
];

export const SAMPLE_CONFIG_RELEASE_BY_REGION: Readonly<
  Record<RegionCode, ConfigReleaseBundleView>
> = {
  "CN-Region": {
    release_id: "rel_cn_2026_11_26",
    region_code: "CN-Region",
    active_config_version: "2026.11.24-cn.2",
    canary_config_version: "2026.11.26-cn.3",
    canary_percent: 10,
    min_observation_sec: 600,
    updated_at_epoch_ms: SAMPLE_BASE_EPOCH_MS - 420_000,
    signing_key_id: "ed25519-cn-release-k2",
    bundle_sha256: "e".repeat(64),
    ed25519_verified: true,
    gate_attestation_verified: true,
    unified_diff_yaml: [
      "@@ -12,4 +12,4 @@",
      " region_code: CN-Region",
      "-hedged_tts_delay_ms: 480",
      "+hedged_tts_delay_ms: 420",
      " target_loudness_lufs: -16.0",
    ].join("\n"),
  },
  "Global-Region": {
    release_id: "rel_gl_2026_11_26",
    region_code: "Global-Region",
    active_config_version: "2026.11.24-gl.1",
    canary_config_version: null,
    canary_percent: 0,
    min_observation_sec: 600,
    updated_at_epoch_ms: SAMPLE_BASE_EPOCH_MS - 900_000,
    signing_key_id: "ed25519-gl-release-k2",
    bundle_sha256: "f".repeat(64),
    ed25519_verified: true,
    gate_attestation_verified: true,
    unified_diff_yaml: [
      "@@ -8,3 +8,3 @@",
      " region_code: Global-Region",
      "-primary_tts_timeout_ms: 2600",
      "+primary_tts_timeout_ms: 2400",
    ].join("\n"),
  },
};

export const SAMPLE_RUNTIME_FLAGS: readonly RuntimeFlagState[] = [
  {
    flag_key: "disable_hedged_tts",
    region_code: "CN-Region",
    enabled: false,
    expires_at_epoch_ms: SAMPLE_BASE_EPOCH_MS + 14_400_000,
    applied_instance_count: 6,
    apply_latency_sec: 1.4,
  },
  {
    flag_key: "cloud_degrade_active",
    region_code: "CN-Region",
    enabled: false,
    expires_at_epoch_ms: SAMPLE_BASE_EPOCH_MS + 7_200_000,
    applied_instance_count: 6,
    apply_latency_sec: 1.1,
  },
  {
    flag_key: "charge_shared_cache_hit",
    region_code: "Global-Region",
    enabled: false,
    expires_at_epoch_ms: SAMPLE_BASE_EPOCH_MS + 21_600_000,
    applied_instance_count: 4,
    apply_latency_sec: 0.9,
  },
];

export const SAMPLE_ALERTS: readonly AdminAlertRecord[] = [
  {
    alert_id: "alt_2026_001",
    region_code: "CN-Region",
    severity: "P1",
    title: "TTS 对冲冗余比例超出 3.0% 预警基线",
    channel_status: "DELIVERED",
    ack_sla_sec: 300,
    elapsed_sec: 115,
    escalation_target: "ops-oncall-cn",
  },
  {
    alert_id: "alt_2026_002",
    region_code: "Global-Region",
    severity: "P2",
    title: "公共缓存回源耗时接近 280 ms 警戒线",
    channel_status: "ACKED",
    ack_sla_sec: 900,
    elapsed_sec: 210,
    escalation_target: "ops-oncall-global",
  },
];

export const SAMPLE_INCIDENTS: readonly AdminIncident[] = [
  {
    incident_id: "INC-2026-0412",
    region_code: "CN-Region",
    severity: "P1",
    status: "MITIGATED",
    summary: "主路语音供应商单节点超时抖动，已通过灰度配置与限时开关隔离",
    linked_flag_keys: ["disable_hedged_tts"],
    linked_release_id: "rel_cn_2026_11_26",
    created_at_epoch_ms: SAMPLE_BASE_EPOCH_MS - 3_600_000,
  },
  {
    incident_id: "INC-2026-0409",
    region_code: "Global-Region",
    severity: "P2",
    status: "RESOLVED",
    summary: "海外区冷启动缓存预热批次延迟，已完成回滚恢复",
    linked_flag_keys: [],
    linked_release_id: "rel_gl_2026_11_26",
    created_at_epoch_ms: SAMPLE_BASE_EPOCH_MS - 86_400_000,
  },
];

export const SAMPLE_CACHE_DENYLIST: readonly PublicCacheDenylistEntry[] = [
  {
    content_sha256: "1".repeat(64),
    region_code: "CN-Region",
    reason_code: "LOUDNESS_OUT_OF_SPEC",
    enforced_at_epoch_ms: SAMPLE_BASE_EPOCH_MS - 2_400_000,
    purge_sla_sec: 60,
  },
  {
    content_sha256: "2".repeat(64),
    region_code: "Global-Region",
    reason_code: "COPYRIGHT_CLAIM",
    enforced_at_epoch_ms: SAMPLE_BASE_EPOCH_MS - 7_200_000,
    purge_sla_sec: 60,
  },
];

export const SAMPLE_COMPLIANCE_INTERCEPTIONS: readonly ComplianceModerationRecord[] = [
  {
    record_id: "cmp_int_cn_001",
    region_code: "CN-Region",
    category: "REGIONAL_POLICY_INTERCEPT",
    content_sha256: "3".repeat(64),
    decision: "BLOCKED_BEFORE_SYNTH",
    created_at_epoch_ms: SAMPLE_BASE_EPOCH_MS - 600_000,
  },
];

export const SAMPLE_COMPLIANCE_COMPLAINTS: readonly ComplianceModerationRecord[] = [
  {
    record_id: "cmp_tkt_cn_001",
    region_code: "CN-Region",
    category: "USER_REPORT_TAKEDOWN",
    content_sha256: "4".repeat(64),
    decision: "QUEUED_FOR_REVIEW",
    created_at_epoch_ms: SAMPLE_BASE_EPOCH_MS - 1_500_000,
  },
];

export const SAMPLE_AUDIT_LOGS: readonly AdminAuditRecordView[] = [
  {
    audit_id: "aud_2026_001",
    admin_id: "adm_solo_operator_01",
    active_role: "ops",
    action: "admin.config.canary_publish",
    target_type: "config_release",
    subject_ref: "sub_7b8c9d0e1f2a3b4c5d6e7f80",
    reason: "INC-2026-0412 灰度下调对冲触发阈值至 420 ms",
    before_summary: { canary_percent: 0, hedged_tts_delay_ms: 480 },
    after_summary: { canary_percent: 10, hedged_tts_delay_ms: 420 },
    trace_id: "trc_2026_canary_001",
    created_at_epoch_ms: SAMPLE_BASE_EPOCH_MS - 420_000,
  },
  {
    audit_id: "aud_2026_002",
    admin_id: "adm_solo_operator_01",
    active_role: "owner",
    action: "admin.quota.compensate",
    target_type: "quota_batch",
    subject_ref: "sub_1a2b3c4d5e6f708192a3b4c5",
    reason: "INC-2026-0412 受影响账号按事件单补偿 10,000 mc",
    before_summary: { credited_account_count: 0 },
    after_summary: { credited_account_count: 1, per_account_mc: 10_000 },
    trace_id: "trc_2026_comp_002",
    created_at_epoch_ms: SAMPLE_BASE_EPOCH_MS - 1_200_000,
  },
];
