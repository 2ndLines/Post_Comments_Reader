-- Post&Comments Reader Main-App Encrypted SQLite Schema (SDD v2.6 Section 7.1)
-- INVARIANTS:
-- 1. Accessed EXCLUSIVELY by Main App process (ShareExtension MUST NEVER open this DB to prevent 0xdead10cc).
-- 2. ZERO third-party login cookies or session tokens stored here (Keychain ONLY).
-- 3. ZERO local screenshot / OCR tables (strictly Out-of-Scope per PRD v2.5).

PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA auto_vacuum = INCREMENTAL;

CREATE TABLE IF NOT EXISTS posts (
    post_id TEXT PRIMARY KEY NOT NULL,
    source_url_enc BLOB NOT NULL,
    source_domain TEXT NOT NULL,
    client_cache_domain TEXT NOT NULL CHECK (client_cache_domain IN ('PUBLIC', 'PRIVATE')),
    detected_source_lang TEXT,
    has_video INTEGER NOT NULL DEFAULT 0,
    video_chapter_mode TEXT NOT NULL DEFAULT 'NONE',
    is_bookmarked_post INTEGER NOT NULL DEFAULT 0,
    is_pruned_metadata_only INTEGER NOT NULL DEFAULT 0,
    created_at_epoch_ms INTEGER NOT NULL,
    last_played_at_epoch_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_posts_retention
    ON posts (is_bookmarked_post, is_pruned_metadata_only, last_played_at_epoch_ms);

CREATE TABLE IF NOT EXISTS units (
    unit_id TEXT NOT NULL,
    post_id TEXT NOT NULL,
    seq_order INTEGER NOT NULL,
    unit_kind TEXT NOT NULL CHECK (unit_kind IN ('POST_BODY', 'VIDEO_TRANSCRIPT', 'COMMENT')),
    author_id_enc BLOB NOT NULL,
    is_anonymous INTEGER NOT NULL DEFAULT 0,
    parent_id TEXT,
    lineage_degraded INTEGER NOT NULL DEFAULT 0,
    media_only_type TEXT NOT NULL DEFAULT 'NONE' CHECK (media_only_type IN ('NONE', 'IMAGE')),
    upvotes INTEGER NOT NULL DEFAULT 0,
    published_offset_hours REAL NOT NULL DEFAULT 0.0,
    clean_text_enc BLOB NOT NULL,
    text_sha256 TEXT NOT NULL,
    PRIMARY KEY (post_id, unit_id),
    FOREIGN KEY (post_id) REFERENCES posts (post_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS bookmarks (
    bookmark_id TEXT PRIMARY KEY NOT NULL,
    post_id TEXT NOT NULL,
    unit_id TEXT NOT NULL,
    chapter_id TEXT NOT NULL,
    offset_ms INTEGER NOT NULL DEFAULT 0,
    created_at_epoch_ms INTEGER NOT NULL,
    FOREIGN KEY (post_id) REFERENCES posts (post_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS audio_lru_segments (
    segment_id TEXT PRIMARY KEY NOT NULL,
    post_id TEXT NOT NULL,
    utterance_id TEXT NOT NULL,
    relative_file_path TEXT NOT NULL,
    byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
    audio_sha256 TEXT NOT NULL,
    is_complete INTEGER NOT NULL DEFAULT 0,
    last_accessed_epoch_ms INTEGER NOT NULL,
    FOREIGN KEY (post_id) REFERENCES posts (post_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_audio_lru_eviction
    ON audio_lru_segments (is_complete, last_accessed_epoch_ms ASC);
