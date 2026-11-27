-- Post&Comments Reader Converged PostgreSQL Initial Schema (Standalone Migration 0001)
-- Execute exclusively via dedicated migration runner (drizzle-kit migrate / psql).
-- NEVER execute DDL automatically inside application startup paths.

CREATE TABLE IF NOT EXISTS users (
  user_id TEXT PRIMARY KEY,
  home_region TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ACTIVE',
  support_code TEXT NOT NULL UNIQUE,
  email_hash TEXT UNIQUE,
  email_enc TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  erased_at TIMESTAMPTZ,
  CONSTRAINT chk_users_home_region CHECK (home_region IN ('CN-Region', 'Global-Region')),
  CONSTRAINT chk_users_status CHECK (status IN ('ACTIVE', 'SUSPENDED', 'ERASED'))
);

CREATE TABLE IF NOT EXISTS user_keys (
  user_id TEXT PRIMARY KEY REFERENCES users (user_id) ON DELETE CASCADE,
  account_scope_hash TEXT NOT NULL UNIQUE,
  wrapped_dek_b64 TEXT NOT NULL,
  kms_key_id TEXT NOT NULL,
  key_version INTEGER NOT NULL DEFAULT 1,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_user_keys_version CHECK (key_version >= 1)
);

CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (user_id) ON DELETE CASCADE,
  refresh_token_hash TEXT NOT NULL UNIQUE,
  session_key_enc TEXT NOT NULL,
  revoked_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_active
  ON sessions (user_id, revoked_at, expires_at);

CREATE TABLE IF NOT EXISTS quota_balances (
  user_id TEXT NOT NULL REFERENCES users (user_id) ON DELETE CASCADE,
  billing_period_key TEXT NOT NULL,
  tier TEXT NOT NULL,
  rate_version TEXT NOT NULL,
  granted_mc BIGINT NOT NULL DEFAULT 0,
  used_mc BIGINT NOT NULL DEFAULT 0,
  adjustment_mc BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, billing_period_key),
  CONSTRAINT chk_quota_balances_tier CHECK (tier IN ('FREE', 'PLUS', 'PRO')),
  CONSTRAINT chk_quota_balances_granted_mc CHECK (granted_mc >= 0),
  CONSTRAINT chk_quota_balances_used_mc CHECK (used_mc >= 0)
);

CREATE TABLE IF NOT EXISTS vendor_usage (
  usage_id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  ephemeral_task_id TEXT NOT NULL,
  caller_source TEXT NOT NULL,
  region_code TEXT NOT NULL,
  stage TEXT NOT NULL,
  seq INTEGER NOT NULL DEFAULT 0,
  channel TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  price_version TEXT NOT NULL,
  failover_from TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cached_input_tokens INTEGER NOT NULL DEFAULT 0,
  billed_chars INTEGER NOT NULL DEFAULT 0,
  billed_tokens INTEGER NOT NULL DEFAULT 0,
  audio_duration_ms INTEGER NOT NULL DEFAULT 0,
  cost_micros BIGINT NOT NULL DEFAULT 0,
  currency TEXT NOT NULL,
  saved_cost_micros BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_vendor_usage_region CHECK (region_code IN ('CN-Region', 'Global-Region')),
  CONSTRAINT chk_vendor_usage_seq CHECK (seq >= 0),
  CONSTRAINT chk_vendor_usage_input_tokens CHECK (input_tokens >= 0),
  CONSTRAINT chk_vendor_usage_output_tokens CHECK (output_tokens >= 0),
  CONSTRAINT chk_vendor_usage_cached_input_tokens CHECK (cached_input_tokens >= 0),
  CONSTRAINT chk_vendor_usage_billed_chars CHECK (billed_chars >= 0),
  CONSTRAINT chk_vendor_usage_billed_tokens CHECK (billed_tokens >= 0),
  CONSTRAINT chk_vendor_usage_audio_duration_ms CHECK (audio_duration_ms >= 0),
  CONSTRAINT chk_vendor_usage_cost_micros CHECK (cost_micros >= 0),
  CONSTRAINT chk_vendor_usage_currency CHECK (currency IN ('CNY', 'USD')),
  CONSTRAINT chk_vendor_usage_saved_cost_micros CHECK (saved_cost_micros >= 0)
);

CREATE INDEX IF NOT EXISTS idx_vendor_usage_caller_created
  ON vendor_usage (caller_source, region_code, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_vendor_usage_task
  ON vendor_usage (ephemeral_task_id, seq);

CREATE TABLE IF NOT EXISTS quota_ledger (
  entry_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users (user_id) ON DELETE RESTRICT,
  billing_period_key TEXT NOT NULL,
  usage_id TEXT REFERENCES vendor_usage (usage_id) ON DELETE SET NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  stage TEXT NOT NULL,
  delta_mc BIGINT NOT NULL,
  reason TEXT NOT NULL,
  rate_version TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_quota_ledger_user_period
  ON quota_ledger (user_id, billing_period_key, created_at DESC);

CREATE TABLE IF NOT EXISTS stream_sessions (
  ephemeral_task_id TEXT PRIMARY KEY,
  account_scope_hash TEXT NOT NULL,
  post_id TEXT NOT NULL,
  effective_cache_domain TEXT NOT NULL,
  controller_epoch INTEGER NOT NULL DEFAULT 1,
  demand_revision INTEGER NOT NULL DEFAULT 1,
  cloud_synthesis_terminal BOOLEAN NOT NULL DEFAULT FALSE,
  handover_payload_json TEXT,
  last_emitted_seq INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_stream_sessions_cache_domain CHECK (effective_cache_domain IN ('PUBLIC', 'PRIVATE')),
  CONSTRAINT chk_stream_sessions_controller_epoch CHECK (controller_epoch >= 1),
  CONSTRAINT chk_stream_sessions_demand_revision CHECK (demand_revision >= 1),
  CONSTRAINT chk_stream_sessions_last_emitted_seq CHECK (last_emitted_seq >= 0)
);

CREATE INDEX IF NOT EXISTS idx_stream_sessions_account
  ON stream_sessions (account_scope_hash, expires_at);

CREATE TABLE IF NOT EXISTS cache_index (
  cache_key TEXT PRIMARY KEY,
  cache_domain TEXT NOT NULL,
  artifact_kind TEXT NOT NULL,
  account_scope_hash TEXT,
  object_key TEXT NOT NULL UNIQUE,
  provider_id TEXT NOT NULL,
  resolved_voice_id TEXT,
  audio_duration_ms INTEGER NOT NULL DEFAULT 0,
  audio_bytes BIGINT NOT NULL DEFAULT 0,
  payload_bytes BIGINT NOT NULL DEFAULT 0,
  server_text_sha256 TEXT NOT NULL,
  audio_sha256 TEXT,
  expires_at TIMESTAMPTZ NOT NULL,
  last_accessed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_cache_index_domain CHECK (cache_domain IN ('PUBLIC', 'PRIVATE')),
  CONSTRAINT chk_cache_index_artifact_kind CHECK (artifact_kind IN ('TEXT_TRANSLATION', 'DIRECTOR_SCRIPT', 'AUDIO_SLICE')),
  CONSTRAINT chk_cache_index_scope_binding CHECK (
    (cache_domain = 'PUBLIC' AND account_scope_hash IS NULL)
    OR (cache_domain = 'PRIVATE' AND account_scope_hash IS NOT NULL)
  ),
  CONSTRAINT chk_cache_index_audio_duration_ms CHECK (audio_duration_ms >= 0),
  CONSTRAINT chk_cache_index_audio_bytes CHECK (audio_bytes >= 0),
  CONSTRAINT chk_cache_index_payload_bytes CHECK (payload_bytes >= 0)
);

CREATE INDEX IF NOT EXISTS idx_cache_index_domain_lru
  ON cache_index (cache_domain, account_scope_hash, last_accessed_at ASC);

CREATE INDEX IF NOT EXISTS idx_cache_index_expires
  ON cache_index (expires_at ASC);

CREATE TABLE IF NOT EXISTS erasure_receipts (
  receipt_id TEXT PRIMARY KEY,
  account_scope_hash TEXT NOT NULL,
  region_code TEXT NOT NULL,
  status TEXT NOT NULL,
  destroyed_dek BOOLEAN NOT NULL,
  deleted_private_objects INTEGER NOT NULL DEFAULT 0,
  revoked_sessions INTEGER NOT NULL DEFAULT 0,
  completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_erasure_receipts_region CHECK (region_code IN ('CN-Region', 'Global-Region')),
  CONSTRAINT chk_erasure_receipts_status CHECK (status IN ('COMPLETED', 'PARTIAL_RETRY_PENDING')),
  CONSTRAINT chk_erasure_receipts_deleted_objects CHECK (deleted_private_objects >= 0),
  CONSTRAINT chk_erasure_receipts_revoked_sessions CHECK (revoked_sessions >= 0)
);

CREATE INDEX IF NOT EXISTS idx_erasure_receipts_scope
  ON erasure_receipts (account_scope_hash, completed_at DESC);

CREATE TABLE IF NOT EXISTS audit_subjects (
  subject_ref TEXT PRIMARY KEY,
  user_id TEXT NOT NULL UNIQUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS admin_audit_log (
  audit_id TEXT PRIMARY KEY,
  admin_id TEXT NOT NULL,
  active_role TEXT NOT NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  subject_ref TEXT,
  reason TEXT NOT NULL,
  before_json TEXT,
  after_json TEXT,
  trace_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT chk_admin_audit_log_role CHECK (active_role IN ('viewer', 'ops', 'compliance', 'owner'))
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_log_created
  ON admin_audit_log (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_log_subject
  ON admin_audit_log (subject_ref, created_at DESC);
