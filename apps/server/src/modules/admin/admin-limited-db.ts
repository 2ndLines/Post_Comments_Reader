import type { CacheDomain, RegionCode } from "@pcr/contracts";
import type {
  AdminAuditLogRecord,
  AuditSubjectRecord,
  CacheIndexRecord,
  DbTransactionPort,
  ErasureReceiptRecord,
  QuotaBalanceRecord,
  QuotaLedgerRecord,
  SanitizedSessionRecord,
  SanitizedUserRecord,
  ServerDatabasePort,
  SessionRecord,
  StreamSessionRecord,
  UserKeyRecord,
  UserPreferencesRecord,
  UserRecord,
  VendorUsageRecord,
} from "../../platform/db/uow.ts";

const ALLOWED_USER_COLUMNS: ReadonlySet<string> = new Set([
  "user_id",
  "home_region",
  "status",
  "support_code",
  "email_hash",
  "created_at",
  "erased_at",
]);

const ALLOWED_SESSION_COLUMNS: ReadonlySet<string> = new Set([
  "session_id",
  "user_id",
  "refresh_token_hash",
  "revoked_at",
  "expires_at",
  "created_at",
]);

function normalizeSqlIdentifier(columnName: string): string {
  return columnName
    .trim()
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase();
}

export class AdminDbPrivilegeError extends Error {
  readonly sqlState = "42501" as const;
  readonly statusCode = 403 as const;
  readonly targetResource: string;
  readonly operation: string;

  constructor(targetResource: string, operation: string, detail?: string) {
    const suffix = detail ? ` (${detail})` : "";
    super(
      `SQLSTATE 42501: permission denied for admin_limited on ${targetResource} [${operation}]${suffix}`,
    );
    this.name = "AdminDbPrivilegeError";
    this.targetResource = targetResource;
    this.operation = operation;
  }
}

export interface AdminLimitedTxPort {
  findUserMetadataById(userId: string): Promise<SanitizedUserRecord | null>;
  findUserMetadataBySupportCode(supportCode: string): Promise<SanitizedUserRecord | null>;
  findSessionMetadataById(sessionId: string): Promise<SanitizedSessionRecord | null>;
  readUserColumn(userId: string, columnName: string): Promise<unknown>;
  readSessionColumn(sessionId: string, columnName: string): Promise<unknown>;
  readUserKeys(userId: string): Promise<never>;
  readUserKeysByAccountScopeHash(accountScopeHash: string): Promise<never>;

  listQuotaBalancesByUserId(userId: string): Promise<QuotaBalanceRecord[]>;
  lockQuotaBalance(userId: string, billingPeriodKey: string): Promise<QuotaBalanceRecord | null>;
  incrementQuotaBalanceAdjustment(
    userId: string,
    billingPeriodKey: string,
    deltaMc: number,
    updatedAt: Date,
  ): Promise<QuotaBalanceRecord | null>;
  updateQuotaBalanceAdjustment(
    userId: string,
    billingPeriodKey: string,
    adjustmentMc: number,
    updatedAt: Date,
  ): Promise<QuotaBalanceRecord | null>;

  insertQuotaLedgerEntry(record: QuotaLedgerRecord): Promise<QuotaLedgerRecord>;
  findQuotaLedgerByIdempotencyKey(idempotencyKey: string): Promise<QuotaLedgerRecord | null>;
  listQuotaLedgerEntries(userId: string, billingPeriodKey: string): Promise<QuotaLedgerRecord[]>;
  listVendorUsageByRegionSince(regionCode: RegionCode, since: Date): Promise<VendorUsageRecord[]>;
  listErasureReceiptsByAccountScopeHash(accountScopeHash: string): Promise<ErasureReceiptRecord[]>;

  insertAuditSubjectIfAbsent(record: AuditSubjectRecord): Promise<AuditSubjectRecord>;
  findAuditSubjectByUserId(userId: string): Promise<AuditSubjectRecord | null>;

  appendAdminAuditLog(record: AdminAuditLogRecord): Promise<AdminAuditLogRecord>;
  listAdminAuditLogs(limit?: number): Promise<AdminAuditLogRecord[]>;
  listAdminAuditLogsBySubjectRef(subjectRef: string): Promise<AdminAuditLogRecord[]>;
  updateAdminAuditLog(auditId: string, patch: Record<string, unknown>): Promise<never>;
  deleteAdminAuditLog(auditId: string): Promise<never>;
  truncateAdminAuditLog(): Promise<never>;
}

function readProjectedUserField(user: SanitizedUserRecord, normalizedColumn: string): unknown {
  const columnValues: Record<string, unknown> = {
    user_id: user.userId,
    home_region: user.homeRegion,
    status: user.status,
    support_code: user.supportCode,
    email_hash: user.emailHash,
    created_at: user.createdAt,
    erased_at: user.erasedAt,
  };
  return columnValues[normalizedColumn] ?? null;
}

function readProjectedSessionField(
  session: SanitizedSessionRecord,
  normalizedColumn: string,
): unknown {
  const columnValues: Record<string, unknown> = {
    session_id: session.sessionId,
    user_id: session.userId,
    refresh_token_hash: session.refreshTokenHash,
    revoked_at: session.revokedAt,
    expires_at: session.expiresAt,
    created_at: session.createdAt,
  };
  return columnValues[normalizedColumn] ?? null;
}

class AdminLimitedTransaction implements AdminLimitedTxPort {
  readonly #tx: DbTransactionPort;

  constructor(tx: DbTransactionPort) {
    this.#tx = tx;
  }

  async findUserMetadataById(userId: string): Promise<SanitizedUserRecord | null> {
    return this.#tx.findUserMetadataById(userId);
  }

  async findUserMetadataBySupportCode(supportCode: string): Promise<SanitizedUserRecord | null> {
    return this.#tx.findUserMetadataBySupportCode(supportCode);
  }

  async findSessionMetadataById(sessionId: string): Promise<SanitizedSessionRecord | null> {
    return this.#tx.findSessionMetadataById(sessionId);
  }

  async readUserColumn(userId: string, columnName: string): Promise<unknown> {
    const normalized = normalizeSqlIdentifier(columnName);
    if (normalized.endsWith("_enc") || !ALLOWED_USER_COLUMNS.has(normalized)) {
      throw new AdminDbPrivilegeError(`users.${normalized}`, "SELECT", "ciphertext column revoked");
    }
    const row = await this.#tx.findUserMetadataById(userId);
    return row ? readProjectedUserField(row, normalized) : null;
  }

  async readSessionColumn(sessionId: string, columnName: string): Promise<unknown> {
    const normalized = normalizeSqlIdentifier(columnName);
    if (normalized.endsWith("_enc") || !ALLOWED_SESSION_COLUMNS.has(normalized)) {
      throw new AdminDbPrivilegeError(
        `sessions.${normalized}`,
        "SELECT",
        "ciphertext column revoked",
      );
    }
    const row = await this.#tx.findSessionMetadataById(sessionId);
    return row ? readProjectedSessionField(row, normalized) : null;
  }

  async readUserKeys(_userId: string): Promise<never> {
    throw new AdminDbPrivilegeError("user_keys", "SELECT", "table completely revoked");
  }

  async readUserKeysByAccountScopeHash(_accountScopeHash: string): Promise<never> {
    throw new AdminDbPrivilegeError("user_keys", "SELECT", "table completely revoked");
  }

  async listQuotaBalancesByUserId(userId: string): Promise<QuotaBalanceRecord[]> {
    return this.#tx.listQuotaBalancesByUserId(userId);
  }

  async lockQuotaBalance(
    userId: string,
    billingPeriodKey: string,
  ): Promise<QuotaBalanceRecord | null> {
    return this.#tx.lockQuotaBalance(userId, billingPeriodKey);
  }

  async incrementQuotaBalanceAdjustment(
    userId: string,
    billingPeriodKey: string,
    deltaMc: number,
    updatedAt: Date,
  ): Promise<QuotaBalanceRecord | null> {
    return this.#tx.incrementQuotaBalanceAdjustment(userId, billingPeriodKey, deltaMc, updatedAt);
  }

  async updateQuotaBalanceAdjustment(
    userId: string,
    billingPeriodKey: string,
    adjustmentMc: number,
    updatedAt: Date,
  ): Promise<QuotaBalanceRecord | null> {
    const existing = await this.#tx.lockQuotaBalance(userId, billingPeriodKey);
    if (existing === null) {
      return null;
    }
    const deltaMc = adjustmentMc - existing.adjustmentMc;
    return this.#tx.incrementQuotaBalanceAdjustment(userId, billingPeriodKey, deltaMc, updatedAt);
  }

  async insertQuotaLedgerEntry(record: QuotaLedgerRecord): Promise<QuotaLedgerRecord> {
    return this.#tx.insertQuotaLedgerEntry(record);
  }

  async findQuotaLedgerByIdempotencyKey(idempotencyKey: string): Promise<QuotaLedgerRecord | null> {
    return this.#tx.findQuotaLedgerByIdempotencyKey(idempotencyKey);
  }

  async listQuotaLedgerEntries(
    userId: string,
    billingPeriodKey: string,
  ): Promise<QuotaLedgerRecord[]> {
    return this.#tx.listQuotaLedgerEntries(userId, billingPeriodKey);
  }

  async listVendorUsageByRegionSince(
    regionCode: RegionCode,
    since: Date,
  ): Promise<VendorUsageRecord[]> {
    return this.#tx.listVendorUsageByRegionSince(regionCode, since);
  }

  async listErasureReceiptsByAccountScopeHash(
    accountScopeHash: string,
  ): Promise<ErasureReceiptRecord[]> {
    return this.#tx.listErasureReceiptsByAccountScopeHash(accountScopeHash);
  }

  async upsertAuditSubject(_record: AuditSubjectRecord): Promise<AuditSubjectRecord> {
    throw new AdminDbPrivilegeError("audit_subjects", "UPDATE");
  }

  async insertAuditSubjectIfAbsent(record: AuditSubjectRecord): Promise<AuditSubjectRecord> {
    return this.#tx.insertAuditSubjectIfAbsent(record);
  }

  async findAuditSubjectByUserId(userId: string): Promise<AuditSubjectRecord | null> {
    return this.#tx.findAuditSubjectByUserId(userId);
  }

  async appendAdminAuditLog(record: AdminAuditLogRecord): Promise<AdminAuditLogRecord> {
    return this.#tx.appendAdminAuditLog(record);
  }

  async listAdminAuditLogs(limit?: number): Promise<AdminAuditLogRecord[]> {
    return this.#tx.listAdminAuditLogs(limit);
  }

  async listAdminAuditLogsBySubjectRef(subjectRef: string): Promise<AdminAuditLogRecord[]> {
    return this.#tx.listAdminAuditLogsBySubjectRef(subjectRef);
  }

  async updateAdminAuditLog(_auditId: string, _patch: Record<string, unknown>): Promise<never> {
    throw new AdminDbPrivilegeError("admin_audit_log", "UPDATE", "APPEND_ONLY_VIOLATION");
  }

  async deleteAdminAuditLog(_auditId: string): Promise<never> {
    throw new AdminDbPrivilegeError("admin_audit_log", "DELETE", "APPEND_ONLY_VIOLATION");
  }

  async truncateAdminAuditLog(): Promise<never> {
    throw new AdminDbPrivilegeError("admin_audit_log", "TRUNCATE", "APPEND_ONLY_VIOLATION");
  }
}

class RestrictedServerDbTransaction implements DbTransactionPort {
  readonly #tx: DbTransactionPort;

  constructor(tx: DbTransactionPort) {
    this.#tx = tx;
  }

  async createUser(_record: UserRecord): Promise<UserRecord> {
    throw new AdminDbPrivilegeError("users", "INSERT");
  }

  async findUserById(_userId: string): Promise<UserRecord | null> {
    throw new AdminDbPrivilegeError("users.email_enc", "SELECT", "full row select forbidden");
  }

  async findUserByEmailHash(_emailHash: string): Promise<UserRecord | null> {
    throw new AdminDbPrivilegeError("users.email_enc", "SELECT", "full row select forbidden");
  }

  async updateUserEmailEnc(_userId: string, _emailEnc: string): Promise<UserRecord | null> {
    throw new AdminDbPrivilegeError("users.email_enc", "UPDATE");
  }

  async findUserMetadataById(userId: string): Promise<SanitizedUserRecord | null> {
    return this.#tx.findUserMetadataById(userId);
  }

  async findUserMetadataBySupportCode(supportCode: string): Promise<SanitizedUserRecord | null> {
    return this.#tx.findUserMetadataBySupportCode(supportCode);
  }

  async markUserErased(_userId: string, _erasedAt: Date): Promise<UserRecord | null> {
    throw new AdminDbPrivilegeError("users", "UPDATE");
  }

  async insertUserKeyIfAbsent(_record: UserKeyRecord): Promise<UserKeyRecord> {
    throw new AdminDbPrivilegeError("user_keys", "INSERT");
  }

  async upsertUserKey(_record: UserKeyRecord): Promise<UserKeyRecord> {
    throw new AdminDbPrivilegeError("user_keys", "UPDATE");
  }

  async findUserKeyByUserId(_userId: string): Promise<UserKeyRecord | null> {
    throw new AdminDbPrivilegeError("user_keys", "SELECT");
  }

  async findUserKeyByAccountScopeHash(_accountScopeHash: string): Promise<UserKeyRecord | null> {
    throw new AdminDbPrivilegeError("user_keys", "SELECT");
  }

  async deleteUserKeyByUserId(_userId: string): Promise<boolean> {
    throw new AdminDbPrivilegeError("user_keys", "DELETE");
  }

  async createSession(_record: SessionRecord): Promise<SessionRecord> {
    throw new AdminDbPrivilegeError("sessions", "INSERT");
  }

  async findSessionById(_sessionId: string): Promise<SessionRecord | null> {
    throw new AdminDbPrivilegeError(
      "sessions.session_key_enc",
      "SELECT",
      "full row select forbidden",
    );
  }

  async findSessionMetadataById(sessionId: string): Promise<SanitizedSessionRecord | null> {
    return this.#tx.findSessionMetadataById(sessionId);
  }

  async findSessionByRefreshTokenHash(_refreshTokenHash: string): Promise<SessionRecord | null> {
    throw new AdminDbPrivilegeError(
      "sessions.session_key_enc",
      "SELECT",
      "full row select forbidden",
    );
  }

  async revokeSessionById(_sessionId: string, _revokedAt: Date): Promise<boolean> {
    throw new AdminDbPrivilegeError("sessions", "UPDATE");
  }

  async revokeAllUserSessions(_userId: string, _revokedAt: Date): Promise<number> {
    throw new AdminDbPrivilegeError("sessions", "UPDATE");
  }

  async upsertUserPreferences(_record: UserPreferencesRecord): Promise<UserPreferencesRecord> {
    throw new AdminDbPrivilegeError("user_preferences", "INSERT");
  }

  async findUserPreferences(_userId: string): Promise<UserPreferencesRecord | null> {
    throw new AdminDbPrivilegeError("user_preferences", "SELECT");
  }

  async deleteUserPreferencesByUserId(_userId: string): Promise<boolean> {
    throw new AdminDbPrivilegeError("user_preferences", "DELETE");
  }

  async upsertQuotaBalance(_record: QuotaBalanceRecord): Promise<QuotaBalanceRecord> {
    throw new AdminDbPrivilegeError("quota_balances", "INSERT");
  }

  async lockQuotaBalance(
    userId: string,
    billingPeriodKey: string,
  ): Promise<QuotaBalanceRecord | null> {
    return this.#tx.lockQuotaBalance(userId, billingPeriodKey);
  }

  async listQuotaBalancesByUserId(userId: string): Promise<QuotaBalanceRecord[]> {
    return this.#tx.listQuotaBalancesByUserId(userId);
  }

  async updateQuotaBalanceUsage(
    _userId: string,
    _billingPeriodKey: string,
    _usedMc: number,
    _adjustmentMc: number,
    _updatedAt: Date,
  ): Promise<QuotaBalanceRecord | null> {
    throw new AdminDbPrivilegeError("quota_balances.used_mc", "UPDATE");
  }

  async incrementQuotaBalanceAdjustment(
    userId: string,
    billingPeriodKey: string,
    deltaMc: number,
    updatedAt: Date,
  ): Promise<QuotaBalanceRecord | null> {
    return this.#tx.incrementQuotaBalanceAdjustment(userId, billingPeriodKey, deltaMc, updatedAt);
  }

  async insertVendorUsage(_record: VendorUsageRecord): Promise<VendorUsageRecord> {
    throw new AdminDbPrivilegeError("vendor_usage", "INSERT");
  }

  async findVendorUsageByIdempotencyKey(idempotencyKey: string): Promise<VendorUsageRecord | null> {
    return this.#tx.findVendorUsageByIdempotencyKey(idempotencyKey);
  }

  async listVendorUsageByTask(ephemeralTaskId: string): Promise<VendorUsageRecord[]> {
    return this.#tx.listVendorUsageByTask(ephemeralTaskId);
  }

  async listVendorUsageByRegionSince(
    regionCode: RegionCode,
    since: Date,
  ): Promise<VendorUsageRecord[]> {
    return this.#tx.listVendorUsageByRegionSince(regionCode, since);
  }

  async insertQuotaLedgerEntry(record: QuotaLedgerRecord): Promise<QuotaLedgerRecord> {
    return this.#tx.insertQuotaLedgerEntry(record);
  }

  async findQuotaLedgerByIdempotencyKey(idempotencyKey: string): Promise<QuotaLedgerRecord | null> {
    return this.#tx.findQuotaLedgerByIdempotencyKey(idempotencyKey);
  }

  async listQuotaLedgerEntries(
    userId: string,
    billingPeriodKey: string,
  ): Promise<QuotaLedgerRecord[]> {
    return this.#tx.listQuotaLedgerEntries(userId, billingPeriodKey);
  }

  async upsertStreamSession(_record: StreamSessionRecord): Promise<StreamSessionRecord> {
    throw new AdminDbPrivilegeError("stream_sessions", "INSERT");
  }

  async findStreamSession(ephemeralTaskId: string): Promise<StreamSessionRecord | null> {
    return this.#tx.findStreamSession(ephemeralTaskId);
  }

  async lockStreamSession(_ephemeralTaskId: string): Promise<StreamSessionRecord | null> {
    throw new AdminDbPrivilegeError("stream_sessions", "UPDATE");
  }

  async deleteStreamSessionsByAccountScopeHash(_accountScopeHash: string): Promise<number> {
    throw new AdminDbPrivilegeError("stream_sessions", "DELETE");
  }

  async upsertCacheIndex(_record: CacheIndexRecord): Promise<CacheIndexRecord> {
    throw new AdminDbPrivilegeError("cache_index", "INSERT");
  }

  async findCacheIndexByKey(cacheKey: string): Promise<CacheIndexRecord | null> {
    return this.#tx.findCacheIndexByKey(cacheKey);
  }

  async touchCacheIndexAccessed(_cacheKey: string, _accessedAt: Date): Promise<void> {
    throw new AdminDbPrivilegeError("cache_index", "UPDATE");
  }

  async listCacheIndexByDomain(
    cacheDomain: CacheDomain,
    accountScopeHash: string | null,
  ): Promise<CacheIndexRecord[]> {
    return this.#tx.listCacheIndexByDomain(cacheDomain, accountScopeHash);
  }

  async deleteCacheIndexByKeys(_cacheKeys: string[]): Promise<number> {
    throw new AdminDbPrivilegeError("cache_index", "DELETE");
  }

  async deleteExpiredCacheIndex(_now: Date): Promise<CacheIndexRecord[]> {
    throw new AdminDbPrivilegeError("cache_index", "DELETE");
  }

  async deletePrivateCacheIndexByAccountScopeHash(
    _accountScopeHash: string,
  ): Promise<CacheIndexRecord[]> {
    throw new AdminDbPrivilegeError("cache_index", "DELETE");
  }

  async insertErasureReceipt(_record: ErasureReceiptRecord): Promise<ErasureReceiptRecord> {
    throw new AdminDbPrivilegeError("erasure_receipts", "INSERT");
  }

  async upsertErasureReceipt(_record: ErasureReceiptRecord): Promise<ErasureReceiptRecord> {
    throw new AdminDbPrivilegeError("erasure_receipts", "UPDATE");
  }

  async findErasureReceiptById(receiptId: string): Promise<ErasureReceiptRecord | null> {
    return this.#tx.findErasureReceiptById(receiptId);
  }

  async listErasureReceiptsByAccountScopeHash(
    accountScopeHash: string,
  ): Promise<ErasureReceiptRecord[]> {
    return this.#tx.listErasureReceiptsByAccountScopeHash(accountScopeHash);
  }

  async upsertAuditSubject(_record: AuditSubjectRecord): Promise<AuditSubjectRecord> {
    throw new AdminDbPrivilegeError("audit_subjects", "UPDATE");
  }

  async insertAuditSubjectIfAbsent(record: AuditSubjectRecord): Promise<AuditSubjectRecord> {
    return this.#tx.insertAuditSubjectIfAbsent(record);
  }

  async findAuditSubjectByUserId(userId: string): Promise<AuditSubjectRecord | null> {
    return this.#tx.findAuditSubjectByUserId(userId);
  }

  async deleteAuditSubjectByUserId(_userId: string): Promise<boolean> {
    throw new AdminDbPrivilegeError("audit_subjects", "DELETE");
  }

  async appendAdminAuditLog(record: AdminAuditLogRecord): Promise<AdminAuditLogRecord> {
    return this.#tx.appendAdminAuditLog(record);
  }

  async listAdminAuditLogs(limit?: number): Promise<AdminAuditLogRecord[]> {
    return this.#tx.listAdminAuditLogs(limit);
  }

  async listAdminAuditLogsBySubjectRef(subjectRef: string): Promise<AdminAuditLogRecord[]> {
    return this.#tx.listAdminAuditLogsBySubjectRef(subjectRef);
  }
}

/**
 * Runtime mirror of PostgreSQL `admin_limited` role privileges.
 * Blocks all reads of `*_enc` columns and `user_keys`, and all mutations on `admin_audit_log`.
 */
export class AdminLimitedDbGuard {
  readonly #db: ServerDatabasePort;

  constructor(db: ServerDatabasePort) {
    this.#db = db;
  }

  async withLimitedTransaction<T>(fn: (tx: AdminLimitedTxPort) => Promise<T>): Promise<T> {
    return this.#db.withTransaction((tx) => fn(new AdminLimitedTransaction(tx)));
  }

  asRestrictedDbPort(): ServerDatabasePort {
    return {
      withTransaction: <T>(fn: (tx: DbTransactionPort) => Promise<T>): Promise<T> =>
        this.#db.withTransaction((tx) => fn(new RestrictedServerDbTransaction(tx))),
      close: (): Promise<void> => this.#db.close(),
    };
  }

  async close(): Promise<void> {
    await this.#db.close();
  }
}
