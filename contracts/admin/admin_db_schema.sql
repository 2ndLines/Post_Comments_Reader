-- Post&Comments Reader Regional Admin Governance Database Schema (Admin SDD v1.0)
-- INVARIANTS:
-- 1. Deployed strictly per isolated RegionCode (CN-Region / Global-Region); ZERO cross-region replication or joins.
-- 2. ZERO raw post/comment bodies, ZERO full external URLs, ZERO third-party login tokens, ZERO local image recognition tables.
-- 3. Maker-Checker separation enforced at DDL level (approved_by_admin_id != proposed_by_admin_id).
-- 4. Append-Only audit trail enforced via BEFORE UPDATE / BEFORE DELETE abort triggers.

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS admin_runtime_param_snapshots (
    snapshot_id TEXT PRIMARY KEY NOT NULL,
    region_code TEXT NOT NULL CHECK (region_code IN ('CN-Region', 'Global-Region')),
    version_seq INTEGER NOT NULL CHECK (version_seq >= 1),
    params_json TEXT NOT NULL,
    params_sha256 TEXT NOT NULL,
    golden_eval_passed INTEGER NOT NULL CHECK (golden_eval_passed IN (0, 1)),
    source_request_id TEXT NOT NULL,
    activated_at_epoch_ms INTEGER NOT NULL,
    UNIQUE (region_code, version_seq)
);

CREATE TABLE IF NOT EXISTS admin_change_requests (
    request_id TEXT PRIMARY KEY NOT NULL,
    region_code TEXT NOT NULL CHECK (region_code IN ('CN-Region', 'Global-Region')),
    request_kind TEXT NOT NULL CHECK (request_kind IN (
        'RUNTIME_PARAMS',
        'PROVIDER_ROUTING',
        'CLOUD_DEGRADE_SWITCH',
        'STATIC_SAMPLE_POST',
        'AB_EXPERIMENT',
        'QUOTA_COMPENSATION'
    )),
    approval_status TEXT NOT NULL CHECK (approval_status IN (
        'DRAFT',
        'PENDING_APPROVAL',
        'APPROVED',
        'REJECTED',
        'ROLLED_BACK'
    )),
    proposed_by_admin_id TEXT NOT NULL,
    proposed_by_role TEXT NOT NULL CHECK (proposed_by_role IN ('DEVOPS', 'PM', 'OPERATIONS', 'SUPPORT', 'APPROVER')),
    before_payload_json TEXT NOT NULL,
    after_payload_json TEXT NOT NULL,
    schema_check_passed INTEGER NOT NULL DEFAULT 0 CHECK (schema_check_passed IN (0, 1)),
    golden_gate_passed INTEGER NOT NULL DEFAULT 0 CHECK (golden_gate_passed IN (0, 1)),
    ticket_ref_id TEXT,
    approved_by_admin_id TEXT,
    review_comment TEXT,
    created_at_epoch_ms INTEGER NOT NULL,
    reviewed_at_epoch_ms INTEGER,
    CHECK (approved_by_admin_id IS NULL OR approved_by_admin_id != proposed_by_admin_id)
);

CREATE INDEX IF NOT EXISTS idx_change_requests_region_status
    ON admin_change_requests (region_code, approval_status, created_at_epoch_ms DESC);

CREATE TABLE IF NOT EXISTS admin_ab_experiments (
    experiment_id TEXT PRIMARY KEY NOT NULL,
    region_code TEXT NOT NULL CHECK (region_code IN ('CN-Region', 'Global-Region')),
    experiment_name TEXT NOT NULL,
    experiment_status TEXT NOT NULL CHECK (experiment_status IN ('DRAFT', 'RUNNING', 'PAUSED', 'CONCLUDED')),
    layer_key TEXT NOT NULL,
    traffic_allocation_pct REAL NOT NULL CHECK (traffic_allocation_pct > 0.0 AND traffic_allocation_pct <= 50.0),
    control_params_json TEXT NOT NULL,
    treatment_params_json TEXT NOT NULL,
    source_request_id TEXT NOT NULL,
    started_at_epoch_ms INTEGER,
    ended_at_epoch_ms INTEGER,
    FOREIGN KEY (source_request_id) REFERENCES admin_change_requests (request_id)
);

CREATE TABLE IF NOT EXISTS admin_provider_rate_cards (
    rate_card_id TEXT PRIMARY KEY NOT NULL,
    region_code TEXT NOT NULL CHECK (region_code IN ('CN-Region', 'Global-Region')),
    provider_kind TEXT NOT NULL CHECK (provider_kind IN ('LLM', 'TTS')),
    provider_name TEXT NOT NULL,
    currency_code TEXT NOT NULL,
    input_per_1k_tokens_cost REAL NOT NULL DEFAULT 0.0 CHECK (input_per_1k_tokens_cost >= 0.0),
    output_per_1k_tokens_cost REAL NOT NULL DEFAULT 0.0 CHECK (output_per_1k_tokens_cost >= 0.0),
    synth_per_10k_chars_cost REAL NOT NULL DEFAULT 0.0 CHECK (synth_per_10k_chars_cost >= 0.0),
    effective_from_epoch_ms INTEGER NOT NULL,
    updated_by_admin_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_daily_compute_rollups (
    stat_date TEXT NOT NULL,
    region_code TEXT NOT NULL CHECK (region_code IN ('CN-Region', 'Global-Region')),
    subscription_tier TEXT NOT NULL CHECK (subscription_tier IN ('FREE', 'PLUS', 'PRO')),
    llm_stage TEXT NOT NULL,
    tts_provider_name TEXT NOT NULL,
    input_tokens_total INTEGER NOT NULL DEFAULT 0 CHECK (input_tokens_total >= 0),
    output_tokens_total INTEGER NOT NULL DEFAULT 0 CHECK (output_tokens_total >= 0),
    tts_primary_chars_total INTEGER NOT NULL DEFAULT 0 CHECK (tts_primary_chars_total >= 0),
    tts_hedged_extra_chars_total INTEGER NOT NULL DEFAULT 0 CHECK (tts_hedged_extra_chars_total >= 0),
    synthesized_standard_sec_total INTEGER NOT NULL DEFAULT 0 CHECK (synthesized_standard_sec_total >= 0),
    public_cache_saved_sec_total INTEGER NOT NULL DEFAULT 0 CHECK (public_cache_saved_sec_total >= 0),
    PRIMARY KEY (stat_date, region_code, subscription_tier, llm_stage, tts_provider_name)
);

CREATE TABLE IF NOT EXISTS admin_daily_growth_rollups (
    stat_date TEXT NOT NULL,
    region_code TEXT NOT NULL CHECK (region_code IN ('CN-Region', 'Global-Region')),
    new_registered_accounts INTEGER NOT NULL DEFAULT 0,
    dau_devices INTEGER NOT NULL DEFAULT 0,
    active_free_accounts INTEGER NOT NULL DEFAULT 0,
    active_plus_accounts INTEGER NOT NULL DEFAULT 0,
    active_pro_accounts INTEGER NOT NULL DEFAULT 0,
    free_to_paid_conversions INTEGER NOT NULL DEFAULT 0,
    quota_402_blocks INTEGER NOT NULL DEFAULT 0,
    quota_handover_events INTEGER NOT NULL DEFAULT 0,
    post_exhaustion_upgrades_24h INTEGER NOT NULL DEFAULT 0,
    net_subscription_revenue REAL NOT NULL DEFAULT 0.0,
    PRIMARY KEY (stat_date, region_code)
);

CREATE TABLE IF NOT EXISTS admin_static_sample_posts (
    sample_id TEXT PRIMARY KEY NOT NULL,
    region_code TEXT NOT NULL CHECK (region_code IN ('CN-Region', 'Global-Region')),
    title TEXT NOT NULL,
    language_code TEXT NOT NULL,
    manifest_url TEXT NOT NULL,
    package_sha256 TEXT NOT NULL,
    package_size_bytes INTEGER NOT NULL CHECK (package_size_bytes > 0),
    is_published INTEGER NOT NULL DEFAULT 0 CHECK (is_published IN (0, 1)),
    play_starts_total INTEGER NOT NULL DEFAULT 0,
    play_completions_total INTEGER NOT NULL DEFAULT 0,
    attributed_signups_total INTEGER NOT NULL DEFAULT 0,
    updated_at_epoch_ms INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_erasure_tracking_jobs (
    job_id TEXT PRIMARY KEY NOT NULL,
    region_code TEXT NOT NULL CHECK (region_code IN ('CN-Region', 'Global-Region')),
    masked_account_ref TEXT NOT NULL,
    job_status TEXT NOT NULL CHECK (job_status IN (
        'QUEUED',
        'IN_PROGRESS',
        'RETRYING_SUBSTEP',
        'SLA_BREACH_RISK',
        'COMPLETED'
    )),
    ledger_erased INTEGER NOT NULL DEFAULT 0 CHECK (ledger_erased IN (0, 1)),
    sessions_erased INTEGER NOT NULL DEFAULT 0 CHECK (sessions_erased IN (0, 1)),
    private_keys_shredded INTEGER NOT NULL DEFAULT 0 CHECK (private_keys_shredded IN (0, 1)),
    client_wipe_dispatched INTEGER NOT NULL DEFAULT 0 CHECK (client_wipe_dispatched IN (0, 1)),
    requested_at_epoch_ms INTEGER NOT NULL,
    sla_deadline_epoch_ms INTEGER NOT NULL,
    completed_at_epoch_ms INTEGER
);

CREATE TABLE IF NOT EXISTS admin_audit_logs (
    audit_id TEXT PRIMARY KEY NOT NULL,
    region_code TEXT NOT NULL CHECK (region_code IN ('CN-Region', 'Global-Region')),
    occurred_at_epoch_ms INTEGER NOT NULL,
    actor_admin_id TEXT NOT NULL,
    actor_role TEXT NOT NULL CHECK (actor_role IN ('DEVOPS', 'PM', 'OPERATIONS', 'SUPPORT', 'APPROVER')),
    source_ip_masked TEXT NOT NULL,
    action_kind TEXT NOT NULL,
    target_resource_id TEXT NOT NULL,
    approver_admin_id TEXT,
    before_snapshot_json TEXT,
    after_snapshot_json TEXT
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_region_time
    ON admin_audit_logs (region_code, occurred_at_epoch_ms DESC);

CREATE TRIGGER IF NOT EXISTS trg_admin_audit_no_update
BEFORE UPDATE ON admin_audit_logs
BEGIN
    SELECT RAISE(ABORT, 'APPEND_ONLY_VIOLATION: admin_audit_logs cannot be updated');
END;

CREATE TRIGGER IF NOT EXISTS trg_admin_audit_no_delete
BEFORE DELETE ON admin_audit_logs
BEGIN
    SELECT RAISE(ABORT, 'APPEND_ONLY_VIOLATION: admin_audit_logs cannot be deleted');
END;
