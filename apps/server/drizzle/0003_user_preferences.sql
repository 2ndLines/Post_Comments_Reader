-- Post&Comments Reader User Preferences Table (Standalone Migration 0003)
-- Execute exclusively via dedicated migration runner (drizzle-kit migrate / psql).

CREATE TABLE IF NOT EXISTS user_preferences (
  user_id TEXT PRIMARY KEY REFERENCES users (user_id) ON DELETE CASCADE,
  language_prefs_json TEXT,
  director_prefs_json TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
