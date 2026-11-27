import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

export const users = pgTable(
  "users",
  {
    userId: text("user_id").primaryKey(),
    homeRegion: text("home_region").notNull(),
    status: text("status").notNull().default("ACTIVE"),
    supportCode: text("support_code").notNull().unique(),
    emailHash: text("email_hash").unique(),
    emailEnc: text("email_enc"),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
    erasedAt: timestamp("erased_at", { withTimezone: true, mode: "date" }),
  },
  (table) => [
    check("chk_users_home_region", sql`${table.homeRegion} IN ('CN-Region', 'Global-Region')`),
    check("chk_users_status", sql`${table.status} IN ('ACTIVE', 'SUSPENDED', 'ERASED')`),
  ],
);

export const userKeys = pgTable(
  "user_keys",
  {
    userId: text("user_id")
      .primaryKey()
      .references(() => users.userId, { onDelete: "cascade" }),
    accountScopeHash: text("account_scope_hash").notNull().unique(),
    wrappedDekB64: text("wrapped_dek_b64").notNull(),
    kmsKeyId: text("kms_key_id").notNull(),
    keyVersion: integer("key_version").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [check("chk_user_keys_version", sql`${table.keyVersion} >= 1`)],
);

export const sessions = pgTable(
  "sessions",
  {
    sessionId: text("session_id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.userId, { onDelete: "cascade" }),
    refreshTokenHash: text("refresh_token_hash").notNull().unique(),
    sessionKeyEnc: text("session_key_enc").notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true, mode: "date" }),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [index("idx_sessions_user_active").on(table.userId, table.revokedAt, table.expiresAt)],
);

export const quotaBalances = pgTable(
  "quota_balances",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.userId, { onDelete: "cascade" }),
    billingPeriodKey: text("billing_period_key").notNull(),
    tier: text("tier").notNull(),
    rateVersion: text("rate_version").notNull(),
    grantedMc: bigint("granted_mc", { mode: "number" }).notNull().default(0),
    usedMc: bigint("used_mc", { mode: "number" }).notNull().default(0),
    adjustmentMc: bigint("adjustment_mc", { mode: "number" }).notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.userId, table.billingPeriodKey] }),
    check("chk_quota_balances_tier", sql`${table.tier} IN ('FREE', 'PLUS', 'PRO')`),
    check("chk_quota_balances_granted_mc", sql`${table.grantedMc} >= 0`),
    check("chk_quota_balances_used_mc", sql`${table.usedMc} >= 0`),
  ],
);

export const vendorUsage = pgTable(
  "vendor_usage",
  {
    usageId: text("usage_id").primaryKey(),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    ephemeralTaskId: text("ephemeral_task_id").notNull(),
    callerSource: text("caller_source").notNull(),
    regionCode: text("region_code").notNull(),
    stage: text("stage").notNull(),
    seq: integer("seq").notNull().default(0),
    channel: text("channel").notNull(),
    providerId: text("provider_id").notNull(),
    modelId: text("model_id").notNull(),
    priceVersion: text("price_version").notNull(),
    failoverFrom: text("failover_from"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cachedInputTokens: integer("cached_input_tokens").notNull().default(0),
    billedChars: integer("billed_chars").notNull().default(0),
    billedTokens: integer("billed_tokens").notNull().default(0),
    audioDurationMs: integer("audio_duration_ms").notNull().default(0),
    costMicros: bigint("cost_micros", { mode: "number" }).notNull().default(0),
    currency: text("currency").notNull(),
    savedCostMicros: bigint("saved_cost_micros", { mode: "number" }).notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    check("chk_vendor_usage_region", sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`),
    check("chk_vendor_usage_seq", sql`${table.seq} >= 0`),
    check("chk_vendor_usage_input_tokens", sql`${table.inputTokens} >= 0`),
    check("chk_vendor_usage_output_tokens", sql`${table.outputTokens} >= 0`),
    check("chk_vendor_usage_cached_input_tokens", sql`${table.cachedInputTokens} >= 0`),
    check("chk_vendor_usage_billed_chars", sql`${table.billedChars} >= 0`),
    check("chk_vendor_usage_billed_tokens", sql`${table.billedTokens} >= 0`),
    check("chk_vendor_usage_audio_duration_ms", sql`${table.audioDurationMs} >= 0`),
    check("chk_vendor_usage_cost_micros", sql`${table.costMicros} >= 0`),
    check("chk_vendor_usage_currency", sql`${table.currency} IN ('CNY', 'USD')`),
    check("chk_vendor_usage_saved_cost_micros", sql`${table.savedCostMicros} >= 0`),
    index("idx_vendor_usage_caller_created").on(
      table.callerSource,
      table.regionCode,
      table.createdAt.desc(),
    ),
    index("idx_vendor_usage_task").on(table.ephemeralTaskId, table.seq),
  ],
);

export const quotaLedger = pgTable(
  "quota_ledger",
  {
    entryId: text("entry_id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.userId, { onDelete: "restrict" }),
    billingPeriodKey: text("billing_period_key").notNull(),
    usageId: text("usage_id").references(() => vendorUsage.usageId, { onDelete: "set null" }),
    idempotencyKey: text("idempotency_key").notNull().unique(),
    stage: text("stage").notNull(),
    deltaMc: bigint("delta_mc", { mode: "number" }).notNull(),
    reason: text("reason").notNull(),
    rateVersion: text("rate_version").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    index("idx_quota_ledger_user_period").on(
      table.userId,
      table.billingPeriodKey,
      table.createdAt.desc(),
    ),
  ],
);

export const streamSessions = pgTable(
  "stream_sessions",
  {
    ephemeralTaskId: text("ephemeral_task_id").primaryKey(),
    accountScopeHash: text("account_scope_hash").notNull(),
    postId: text("post_id").notNull(),
    effectiveCacheDomain: text("effective_cache_domain").notNull(),
    controllerEpoch: integer("controller_epoch").notNull().default(1),
    demandRevision: integer("demand_revision").notNull().default(1),
    cloudSynthesisTerminal: boolean("cloud_synthesis_terminal").notNull().default(false),
    handoverPayloadJson: text("handover_payload_json"),
    lastEmittedSeq: integer("last_emitted_seq").notNull().default(0),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "chk_stream_sessions_cache_domain",
      sql`${table.effectiveCacheDomain} IN ('PUBLIC', 'PRIVATE')`,
    ),
    check("chk_stream_sessions_controller_epoch", sql`${table.controllerEpoch} >= 1`),
    check("chk_stream_sessions_demand_revision", sql`${table.demandRevision} >= 1`),
    check("chk_stream_sessions_last_emitted_seq", sql`${table.lastEmittedSeq} >= 0`),
    index("idx_stream_sessions_account").on(table.accountScopeHash, table.expiresAt),
  ],
);

export const cacheIndex = pgTable(
  "cache_index",
  {
    cacheKey: text("cache_key").primaryKey(),
    cacheDomain: text("cache_domain").notNull(),
    artifactKind: text("artifact_kind").notNull(),
    accountScopeHash: text("account_scope_hash"),
    objectKey: text("object_key").notNull().unique(),
    providerId: text("provider_id").notNull(),
    resolvedVoiceId: text("resolved_voice_id"),
    audioDurationMs: integer("audio_duration_ms").notNull().default(0),
    audioBytes: bigint("audio_bytes", { mode: "number" }).notNull().default(0),
    payloadBytes: bigint("payload_bytes", { mode: "number" }).notNull().default(0),
    serverTextSha256: text("server_text_sha256").notNull(),
    audioSha256: text("audio_sha256"),
    expiresAt: timestamp("expires_at", { withTimezone: true, mode: "date" }).notNull(),
    lastAccessedAt: timestamp("last_accessed_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    check("chk_cache_index_domain", sql`${table.cacheDomain} IN ('PUBLIC', 'PRIVATE')`),
    check(
      "chk_cache_index_artifact_kind",
      sql`${table.artifactKind} IN ('TEXT_TRANSLATION', 'DIRECTOR_SCRIPT', 'AUDIO_SLICE')`,
    ),
    check(
      "chk_cache_index_scope_binding",
      sql`(${table.cacheDomain} = 'PUBLIC' AND ${table.accountScopeHash} IS NULL) OR (${table.cacheDomain} = 'PRIVATE' AND ${table.accountScopeHash} IS NOT NULL)`,
    ),
    check("chk_cache_index_audio_duration_ms", sql`${table.audioDurationMs} >= 0`),
    check("chk_cache_index_audio_bytes", sql`${table.audioBytes} >= 0`),
    check("chk_cache_index_payload_bytes", sql`${table.payloadBytes} >= 0`),
    index("idx_cache_index_domain_lru").on(
      table.cacheDomain,
      table.accountScopeHash,
      table.lastAccessedAt.asc(),
    ),
    index("idx_cache_index_expires").on(table.expiresAt.asc()),
  ],
);

export const erasureReceipts = pgTable(
  "erasure_receipts",
  {
    receiptId: text("receipt_id").primaryKey(),
    accountScopeHash: text("account_scope_hash").notNull(),
    regionCode: text("region_code").notNull(),
    status: text("status").notNull(),
    destroyedDek: boolean("destroyed_dek").notNull(),
    deletedPrivateObjects: integer("deleted_private_objects").notNull().default(0),
    revokedSessions: integer("revoked_sessions").notNull().default(0),
    completedAt: timestamp("completed_at", { withTimezone: true, mode: "date" })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    check(
      "chk_erasure_receipts_region",
      sql`${table.regionCode} IN ('CN-Region', 'Global-Region')`,
    ),
    check(
      "chk_erasure_receipts_status",
      sql`${table.status} IN ('COMPLETED', 'PARTIAL_RETRY_PENDING')`,
    ),
    check("chk_erasure_receipts_deleted_objects", sql`${table.deletedPrivateObjects} >= 0`),
    check("chk_erasure_receipts_revoked_sessions", sql`${table.revokedSessions} >= 0`),
    index("idx_erasure_receipts_scope").on(table.accountScopeHash, table.completedAt.desc()),
  ],
);

export const auditSubjects = pgTable("audit_subjects", {
  subjectRef: text("subject_ref").primaryKey(),
  userId: text("user_id").notNull().unique(),
  createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

export const adminAuditLog = pgTable(
  "admin_audit_log",
  {
    auditId: text("audit_id").primaryKey(),
    adminId: text("admin_id").notNull(),
    activeRole: text("active_role").notNull(),
    action: text("action").notNull(),
    targetType: text("target_type").notNull(),
    subjectRef: text("subject_ref"),
    reason: text("reason").notNull(),
    beforeJson: text("before_json"),
    afterJson: text("after_json"),
    traceId: text("trace_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
  },
  (table) => [
    check(
      "chk_admin_audit_log_role",
      sql`${table.activeRole} IN ('viewer', 'ops', 'compliance', 'owner')`,
    ),
    index("idx_admin_audit_log_created").on(table.createdAt.desc()),
    index("idx_admin_audit_log_subject").on(table.subjectRef, table.createdAt.desc()),
  ],
);

export const userPreferences = pgTable("user_preferences", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.userId, { onDelete: "cascade" }),
  languagePrefsJson: text("language_prefs_json"),
  directorPrefsJson: text("director_prefs_json"),
  updatedAt: timestamp("updated_at", { withTimezone: true, mode: "date" }).notNull().defaultNow(),
});

export const schema = {
  users,
  userKeys,
  sessions,
  quotaBalances,
  vendorUsage,
  quotaLedger,
  streamSessions,
  cacheIndex,
  erasureReceipts,
  auditSubjects,
  adminAuditLog,
  userPreferences,
} as const;
