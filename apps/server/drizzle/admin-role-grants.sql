-- Post&Comments Reader admin-api Column/Table Physical Restriction Migration
-- Aligned with 0002_roles_and_grants.sql for standalone execution on regional PostgreSQL.
-- Enforces physical engine-level separation for admin_limited role:
--   1. Column-level SELECT on users & sessions EXCLUDING all *_enc ciphertext columns.
--   2. Complete REVOKE on user_keys (per-user KMS wrapped DEKs).
--   3. Append-only SELECT + INSERT on admin_audit_log with BEFORE UPDATE/DELETE/TRUNCATE triggers.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'admin_limited') THEN
    CREATE ROLE admin_limited NOLOGIN;
  END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO admin_limited;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM admin_limited;
REVOKE ALL ON TABLE users, user_keys, sessions FROM PUBLIC;

-- Users: allow non-ciphertext metadata reads ONLY; physically forbid reading email_enc.
GRANT SELECT (user_id, home_region, status, support_code, email_hash, created_at, erased_at)
  ON users TO admin_limited;
REVOKE SELECT (email_enc) ON users FROM admin_limited;

-- User keys (per-user wrapped DEKs): zero privileges for admin_limited.
REVOKE ALL ON TABLE user_keys FROM admin_limited;
REVOKE SELECT ON TABLE user_keys FROM admin_limited;

-- Sessions: allow non-ciphertext metadata reads ONLY; physically forbid reading session_key_enc.
GRANT SELECT (session_id, user_id, refresh_token_hash, revoked_at, expires_at, created_at)
  ON sessions TO admin_limited;
REVOKE SELECT (session_key_enc) ON sessions FROM admin_limited;

-- Operational billing, cache metadata, and erasure receipts.
GRANT SELECT ON TABLE
  vendor_usage,
  stream_sessions,
  cache_index,
  erasure_receipts
  TO admin_limited;

-- Compensation ledger & balance adjustment grants (no deletes/updates on ledger).
GRANT SELECT, UPDATE (adjustment_mc, updated_at) ON TABLE quota_balances TO admin_limited;
GRANT SELECT, INSERT ON TABLE quota_ledger TO admin_limited;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE quota_ledger FROM admin_limited;

-- HMAC subject pseudonym registration (insert/read only; deletion reserved for account erasure role).
GRANT SELECT, INSERT ON TABLE audit_subjects TO admin_limited;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_subjects FROM admin_limited;

-- Audit log: strictly append-only (SELECT + INSERT only; UPDATE/DELETE/TRUNCATE forbidden).
GRANT SELECT, INSERT ON TABLE admin_audit_log TO admin_limited;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE admin_audit_log FROM admin_limited;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE admin_audit_log FROM PUBLIC;

-- Engine-level immutability triggers preventing UPDATE, DELETE, or TRUNCATE on admin_audit_log.
CREATE OR REPLACE FUNCTION prevent_admin_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'APPEND_ONLY_VIOLATION: admin_audit_log cannot be modified, deleted, or truncated'
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_admin_audit_log_no_update ON admin_audit_log;
CREATE TRIGGER trg_admin_audit_log_no_update
  BEFORE UPDATE ON admin_audit_log
  FOR EACH ROW
  EXECUTE FUNCTION prevent_admin_audit_log_mutation();

DROP TRIGGER IF EXISTS trg_admin_audit_log_no_delete ON admin_audit_log;
CREATE TRIGGER trg_admin_audit_log_no_delete
  BEFORE DELETE ON admin_audit_log
  FOR EACH ROW
  EXECUTE FUNCTION prevent_admin_audit_log_mutation();

DROP TRIGGER IF EXISTS trg_admin_audit_log_no_truncate ON admin_audit_log;
CREATE TRIGGER trg_admin_audit_log_no_truncate
  BEFORE TRUNCATE ON admin_audit_log
  FOR EACH STATEMENT
  EXECUTE FUNCTION prevent_admin_audit_log_mutation();
