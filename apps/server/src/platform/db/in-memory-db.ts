import type { CacheDomain, RegionCode } from "@pcr/contracts";
import {
  type AdminAuditLogRecord,
  type AuditSubjectRecord,
  type CacheIndexRecord,
  type DbTransactionPort,
  type ErasureReceiptRecord,
  PrivateCacheForbiddenError,
  type QuotaBalanceRecord,
  type QuotaLedgerRecord,
  type SanitizedSessionRecord,
  type SanitizedUserRecord,
  type ServerDatabasePort,
  type SessionRecord,
  type StreamSessionRecord,
  type UserKeyRecord,
  type UserPreferencesRecord,
  type UserRecord,
  type VendorUsageRecord,
} from "./uow.ts";

interface InMemoryState {
  users: Map<string, UserRecord>;
  userKeys: Map<string, UserKeyRecord>;
  sessions: Map<string, SessionRecord>;
  userPreferences: Map<string, UserPreferencesRecord>;
  quotaBalances: Map<string, QuotaBalanceRecord>;
  vendorUsage: Map<string, VendorUsageRecord>;
  quotaLedger: Map<string, QuotaLedgerRecord>;
  streamSessions: Map<string, StreamSessionRecord>;
  cacheIndex: Map<string, CacheIndexRecord>;
  erasureReceipts: Map<string, ErasureReceiptRecord>;
  auditSubjects: Map<string, AuditSubjectRecord>;
  adminAuditLog: Map<string, AdminAuditLogRecord>;
}

function createEmptyState(): InMemoryState {
  return {
    users: new Map(),
    userKeys: new Map(),
    sessions: new Map(),
    userPreferences: new Map(),
    quotaBalances: new Map(),
    vendorUsage: new Map(),
    quotaLedger: new Map(),
    streamSessions: new Map(),
    cacheIndex: new Map(),
    erasureReceipts: new Map(),
    auditSubjects: new Map(),
    adminAuditLog: new Map(),
  };
}

function cloneMap<T>(source: Map<string, T>): Map<string, T> {
  const cloned = new Map<string, T>();
  for (const [k, v] of source.entries()) {
    cloned.set(k, { ...v });
  }
  return cloned;
}

function cloneState(state: InMemoryState): InMemoryState {
  return {
    users: cloneMap(state.users),
    userKeys: cloneMap(state.userKeys),
    sessions: cloneMap(state.sessions),
    userPreferences: cloneMap(state.userPreferences),
    quotaBalances: cloneMap(state.quotaBalances),
    vendorUsage: cloneMap(state.vendorUsage),
    quotaLedger: cloneMap(state.quotaLedger),
    streamSessions: cloneMap(state.streamSessions),
    cacheIndex: cloneMap(state.cacheIndex),
    erasureReceipts: cloneMap(state.erasureReceipts),
    auditSubjects: cloneMap(state.auditSubjects),
    adminAuditLog: cloneMap(state.adminAuditLog),
  };
}

function quotaBalanceKey(userId: string, billingPeriodKey: string): string {
  return `${userId}::${billingPeriodKey}`;
}

function assertUniqueField<T>(
  map: Map<string, T>,
  predicate: (record: T) => boolean,
  constraintName: string,
): void {
  for (const record of map.values()) {
    if (predicate(record)) {
      throw new Error(`UNIQUE_CONSTRAINT_VIOLATION:${constraintName}`);
    }
  }
}

class InMemoryTransaction implements DbTransactionPort {
  readonly #state: InMemoryState;

  constructor(state: InMemoryState) {
    this.#state = state;
  }

  async createUser(record: UserRecord): Promise<UserRecord> {
    if (this.#state.users.has(record.userId)) {
      throw new Error("UNIQUE_CONSTRAINT_VIOLATION:users.user_id");
    }
    assertUniqueField(
      this.#state.users,
      (row) => row.supportCode === record.supportCode,
      "users.support_code",
    );
    if (record.emailHash !== null) {
      assertUniqueField(
        this.#state.users,
        (row) => row.emailHash === record.emailHash,
        "users.email_hash",
      );
    }
    const copy = { ...record };
    this.#state.users.set(record.userId, copy);
    return { ...copy };
  }

  async findUserById(userId: string): Promise<UserRecord | null> {
    const found = this.#state.users.get(userId);
    return found ? { ...found } : null;
  }

  async findUserByEmailHash(emailHash: string): Promise<UserRecord | null> {
    for (const found of this.#state.users.values()) {
      if (found.emailHash === emailHash) {
        return { ...found };
      }
    }
    return null;
  }

  async updateUserEmailEnc(userId: string, emailEnc: string): Promise<UserRecord | null> {
    const existing = this.#state.users.get(userId);
    if (!existing) {
      return null;
    }
    const updated: UserRecord = { ...existing, emailEnc };
    this.#state.users.set(userId, updated);
    return { ...updated };
  }

  async findUserMetadataById(userId: string): Promise<SanitizedUserRecord | null> {
    const found = this.#state.users.get(userId);
    if (!found) {
      return null;
    }
    return {
      userId: found.userId,
      homeRegion: found.homeRegion,
      status: found.status,
      supportCode: found.supportCode,
      emailHash: found.emailHash,
      createdAt: found.createdAt,
      erasedAt: found.erasedAt,
    };
  }

  async findUserMetadataBySupportCode(supportCode: string): Promise<SanitizedUserRecord | null> {
    for (const found of this.#state.users.values()) {
      if (found.supportCode === supportCode) {
        return {
          userId: found.userId,
          homeRegion: found.homeRegion,
          status: found.status,
          supportCode: found.supportCode,
          emailHash: found.emailHash,
          createdAt: found.createdAt,
          erasedAt: found.erasedAt,
        };
      }
    }
    return null;
  }

  async markUserErased(userId: string, erasedAt: Date): Promise<UserRecord | null> {
    const existing = this.#state.users.get(userId);
    if (!existing) {
      return null;
    }
    const updated: UserRecord = {
      ...existing,
      status: "ERASED",
      emailEnc: null,
      emailHash: null,
      erasedAt: existing.erasedAt ?? erasedAt,
    };
    this.#state.users.set(userId, updated);
    return { ...updated };
  }

  async insertUserKeyIfAbsent(record: UserKeyRecord): Promise<UserKeyRecord> {
    const existing = this.#state.userKeys.get(record.userId);
    if (existing) {
      return { ...existing };
    }
    assertUniqueField(
      this.#state.userKeys,
      (row) => row.accountScopeHash === record.accountScopeHash && row.userId !== record.userId,
      "user_keys.account_scope_hash",
    );
    const copy = { ...record };
    this.#state.userKeys.set(record.userId, copy);
    return { ...copy };
  }

  async upsertUserKey(record: UserKeyRecord): Promise<UserKeyRecord> {
    assertUniqueField(
      this.#state.userKeys,
      (row) => row.accountScopeHash === record.accountScopeHash && row.userId !== record.userId,
      "user_keys.account_scope_hash",
    );
    const copy = { ...record };
    this.#state.userKeys.set(record.userId, copy);
    return { ...copy };
  }

  async findUserKeyByUserId(userId: string): Promise<UserKeyRecord | null> {
    const found = this.#state.userKeys.get(userId);
    return found ? { ...found } : null;
  }

  async findUserKeyByAccountScopeHash(accountScopeHash: string): Promise<UserKeyRecord | null> {
    for (const row of this.#state.userKeys.values()) {
      if (row.accountScopeHash === accountScopeHash) {
        return { ...row };
      }
    }
    return null;
  }

  async deleteUserKeyByUserId(userId: string): Promise<boolean> {
    return this.#state.userKeys.delete(userId);
  }

  async createSession(record: SessionRecord): Promise<SessionRecord> {
    if (this.#state.sessions.has(record.sessionId)) {
      throw new Error("UNIQUE_CONSTRAINT_VIOLATION:sessions.session_id");
    }
    assertUniqueField(
      this.#state.sessions,
      (row) => row.refreshTokenHash === record.refreshTokenHash,
      "sessions.refresh_token_hash",
    );
    const copy = { ...record };
    this.#state.sessions.set(record.sessionId, copy);
    return { ...copy };
  }

  async findSessionById(sessionId: string): Promise<SessionRecord | null> {
    const found = this.#state.sessions.get(sessionId);
    return found ? { ...found } : null;
  }

  async findSessionMetadataById(sessionId: string): Promise<SanitizedSessionRecord | null> {
    const found = this.#state.sessions.get(sessionId);
    if (!found) {
      return null;
    }
    return {
      sessionId: found.sessionId,
      userId: found.userId,
      refreshTokenHash: found.refreshTokenHash,
      revokedAt: found.revokedAt,
      expiresAt: found.expiresAt,
      createdAt: found.createdAt,
    };
  }

  async findSessionByRefreshTokenHash(refreshTokenHash: string): Promise<SessionRecord | null> {
    for (const row of this.#state.sessions.values()) {
      if (row.refreshTokenHash === refreshTokenHash) {
        return { ...row };
      }
    }
    return null;
  }

  async revokeSessionById(sessionId: string, revokedAt: Date): Promise<boolean> {
    const row = this.#state.sessions.get(sessionId);
    if (!row || row.revokedAt !== null) {
      return false;
    }
    this.#state.sessions.set(sessionId, { ...row, revokedAt });
    return true;
  }

  async revokeAllUserSessions(userId: string, revokedAt: Date): Promise<number> {
    let count = 0;
    for (const [sessionId, row] of this.#state.sessions.entries()) {
      if (row.userId === userId && row.revokedAt === null) {
        this.#state.sessions.set(sessionId, { ...row, revokedAt });
        count += 1;
      }
    }
    return count;
  }

  async upsertUserPreferences(record: UserPreferencesRecord): Promise<UserPreferencesRecord> {
    const copy = { ...record };
    this.#state.userPreferences.set(record.userId, copy);
    return { ...copy };
  }

  async findUserPreferences(userId: string): Promise<UserPreferencesRecord | null> {
    const found = this.#state.userPreferences.get(userId);
    return found ? { ...found } : null;
  }

  async deleteUserPreferencesByUserId(userId: string): Promise<boolean> {
    return this.#state.userPreferences.delete(userId);
  }

  async upsertQuotaBalance(record: QuotaBalanceRecord): Promise<QuotaBalanceRecord> {
    const copy = { ...record };
    this.#state.quotaBalances.set(quotaBalanceKey(record.userId, record.billingPeriodKey), copy);
    return { ...copy };
  }

  async lockQuotaBalance(
    userId: string,
    billingPeriodKey: string,
  ): Promise<QuotaBalanceRecord | null> {
    const found = this.#state.quotaBalances.get(quotaBalanceKey(userId, billingPeriodKey));
    return found ? { ...found } : null;
  }

  async listQuotaBalancesByUserId(userId: string): Promise<QuotaBalanceRecord[]> {
    const matches: QuotaBalanceRecord[] = [];
    for (const row of this.#state.quotaBalances.values()) {
      if (row.userId === userId) {
        matches.push({ ...row });
      }
    }
    return matches.sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime());
  }

  async updateQuotaBalanceUsage(
    userId: string,
    billingPeriodKey: string,
    usedMc: number,
    adjustmentMc: number,
    updatedAt: Date,
  ): Promise<QuotaBalanceRecord | null> {
    const key = quotaBalanceKey(userId, billingPeriodKey);
    const existing = this.#state.quotaBalances.get(key);
    if (!existing) {
      return null;
    }
    const updated: QuotaBalanceRecord = {
      ...existing,
      usedMc,
      adjustmentMc,
      updatedAt,
    };
    this.#state.quotaBalances.set(key, updated);
    return { ...updated };
  }

  async incrementQuotaBalanceAdjustment(
    userId: string,
    billingPeriodKey: string,
    deltaMc: number,
    updatedAt: Date,
  ): Promise<QuotaBalanceRecord | null> {
    const key = quotaBalanceKey(userId, billingPeriodKey);
    const existing = this.#state.quotaBalances.get(key);
    if (!existing) {
      return null;
    }
    const updated: QuotaBalanceRecord = {
      ...existing,
      adjustmentMc: existing.adjustmentMc + deltaMc,
      updatedAt,
    };
    this.#state.quotaBalances.set(key, updated);
    return { ...updated };
  }

  async insertVendorUsage(record: VendorUsageRecord): Promise<VendorUsageRecord> {
    if (this.#state.vendorUsage.has(record.usageId)) {
      throw new Error("UNIQUE_CONSTRAINT_VIOLATION:vendor_usage.usage_id");
    }
    assertUniqueField(
      this.#state.vendorUsage,
      (row) => row.idempotencyKey === record.idempotencyKey,
      "vendor_usage.idempotency_key",
    );
    const copy = { ...record };
    this.#state.vendorUsage.set(record.usageId, copy);
    return { ...copy };
  }

  async findVendorUsageByIdempotencyKey(idempotencyKey: string): Promise<VendorUsageRecord | null> {
    for (const row of this.#state.vendorUsage.values()) {
      if (row.idempotencyKey === idempotencyKey) {
        return { ...row };
      }
    }
    return null;
  }

  async listVendorUsageByTask(ephemeralTaskId: string): Promise<VendorUsageRecord[]> {
    const matches: VendorUsageRecord[] = [];
    for (const row of this.#state.vendorUsage.values()) {
      if (row.ephemeralTaskId === ephemeralTaskId) {
        matches.push({ ...row });
      }
    }
    return matches.sort((a, b) => a.seq - b.seq || a.createdAt.getTime() - b.createdAt.getTime());
  }

  async listVendorUsageByRegionSince(
    regionCode: RegionCode,
    since: Date,
  ): Promise<VendorUsageRecord[]> {
    const sinceMs = since.getTime();
    const matches: VendorUsageRecord[] = [];
    for (const row of this.#state.vendorUsage.values()) {
      if (row.regionCode === regionCode && row.createdAt.getTime() >= sinceMs) {
        matches.push({ ...row });
      }
    }
    return matches.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  async insertQuotaLedgerEntry(record: QuotaLedgerRecord): Promise<QuotaLedgerRecord> {
    if (this.#state.quotaLedger.has(record.entryId)) {
      throw new Error("UNIQUE_CONSTRAINT_VIOLATION:quota_ledger.entry_id");
    }
    assertUniqueField(
      this.#state.quotaLedger,
      (row) => row.idempotencyKey === record.idempotencyKey,
      "quota_ledger.idempotency_key",
    );
    const copy = { ...record };
    this.#state.quotaLedger.set(record.entryId, copy);
    return { ...copy };
  }

  async findQuotaLedgerByIdempotencyKey(idempotencyKey: string): Promise<QuotaLedgerRecord | null> {
    for (const row of this.#state.quotaLedger.values()) {
      if (row.idempotencyKey === idempotencyKey) {
        return { ...row };
      }
    }
    return null;
  }

  async listQuotaLedgerEntries(
    userId: string,
    billingPeriodKey: string,
  ): Promise<QuotaLedgerRecord[]> {
    const matches: QuotaLedgerRecord[] = [];
    for (const row of this.#state.quotaLedger.values()) {
      if (row.userId === userId && row.billingPeriodKey === billingPeriodKey) {
        matches.push({ ...row });
      }
    }
    return matches.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }

  async upsertStreamSession(record: StreamSessionRecord): Promise<StreamSessionRecord> {
    const copy = { ...record };
    this.#state.streamSessions.set(record.ephemeralTaskId, copy);
    return { ...copy };
  }

  async findStreamSession(ephemeralTaskId: string): Promise<StreamSessionRecord | null> {
    const found = this.#state.streamSessions.get(ephemeralTaskId);
    return found ? { ...found } : null;
  }

  async lockStreamSession(ephemeralTaskId: string): Promise<StreamSessionRecord | null> {
    const found = this.#state.streamSessions.get(ephemeralTaskId);
    return found ? { ...found } : null;
  }

  async deleteStreamSessionsByAccountScopeHash(accountScopeHash: string): Promise<number> {
    let deleted = 0;
    for (const [taskId, row] of this.#state.streamSessions.entries()) {
      if (row.accountScopeHash === accountScopeHash) {
        this.#state.streamSessions.delete(taskId);
        deleted += 1;
      }
    }
    return deleted;
  }

  async upsertCacheIndex(record: CacheIndexRecord): Promise<CacheIndexRecord> {
    const existing = this.#state.cacheIndex.get(record.cacheKey);
    if (
      existing &&
      (existing.cacheDomain !== record.cacheDomain ||
        existing.accountScopeHash !== record.accountScopeHash)
    ) {
      throw new PrivateCacheForbiddenError(
        "Cannot overwrite existing cache key belonging to another domain or account",
      );
    }
    assertUniqueField(
      this.#state.cacheIndex,
      (row) => row.objectKey === record.objectKey && row.cacheKey !== record.cacheKey,
      "cache_index.object_key",
    );
    const copy = { ...record };
    this.#state.cacheIndex.set(record.cacheKey, copy);
    return { ...copy };
  }

  async findCacheIndexByKey(cacheKey: string): Promise<CacheIndexRecord | null> {
    const found = this.#state.cacheIndex.get(cacheKey);
    return found ? { ...found } : null;
  }

  async touchCacheIndexAccessed(cacheKey: string, accessedAt: Date): Promise<void> {
    const existing = this.#state.cacheIndex.get(cacheKey);
    if (existing) {
      this.#state.cacheIndex.set(cacheKey, { ...existing, lastAccessedAt: accessedAt });
    }
  }

  async listCacheIndexByDomain(
    cacheDomain: CacheDomain,
    accountScopeHash: string | null,
  ): Promise<CacheIndexRecord[]> {
    const rows: CacheIndexRecord[] = [];
    for (const row of this.#state.cacheIndex.values()) {
      if (row.cacheDomain === cacheDomain && row.accountScopeHash === accountScopeHash) {
        rows.push({ ...row });
      }
    }
    return rows.sort((a, b) => a.lastAccessedAt.getTime() - b.lastAccessedAt.getTime());
  }

  async deleteCacheIndexByKeys(cacheKeys: string[]): Promise<number> {
    let deleted = 0;
    for (const key of cacheKeys) {
      if (this.#state.cacheIndex.delete(key)) {
        deleted += 1;
      }
    }
    return deleted;
  }

  async deleteExpiredCacheIndex(now: Date): Promise<CacheIndexRecord[]> {
    const nowEpochMs = now.getTime();
    const expired: CacheIndexRecord[] = [];
    for (const [key, row] of this.#state.cacheIndex.entries()) {
      if (row.expiresAt.getTime() <= nowEpochMs) {
        expired.push({ ...row });
        this.#state.cacheIndex.delete(key);
      }
    }
    return expired;
  }

  async deletePrivateCacheIndexByAccountScopeHash(
    accountScopeHash: string,
  ): Promise<CacheIndexRecord[]> {
    const deleted: CacheIndexRecord[] = [];
    for (const [key, row] of this.#state.cacheIndex.entries()) {
      if (row.cacheDomain === "PRIVATE" && row.accountScopeHash === accountScopeHash) {
        deleted.push({ ...row });
        this.#state.cacheIndex.delete(key);
      }
    }
    return deleted;
  }

  async insertErasureReceipt(record: ErasureReceiptRecord): Promise<ErasureReceiptRecord> {
    if (this.#state.erasureReceipts.has(record.receiptId)) {
      throw new Error("UNIQUE_CONSTRAINT_VIOLATION:erasure_receipts.receipt_id");
    }
    const copy = { ...record };
    this.#state.erasureReceipts.set(record.receiptId, copy);
    return { ...copy };
  }

  async upsertErasureReceipt(record: ErasureReceiptRecord): Promise<ErasureReceiptRecord> {
    const copy = { ...record };
    this.#state.erasureReceipts.set(record.receiptId, copy);
    return { ...copy };
  }

  async findErasureReceiptById(receiptId: string): Promise<ErasureReceiptRecord | null> {
    const found = this.#state.erasureReceipts.get(receiptId);
    return found ? { ...found } : null;
  }

  async listErasureReceiptsByAccountScopeHash(
    accountScopeHash: string,
  ): Promise<ErasureReceiptRecord[]> {
    const matches: ErasureReceiptRecord[] = [];
    for (const row of this.#state.erasureReceipts.values()) {
      if (row.accountScopeHash === accountScopeHash) {
        matches.push({ ...row });
      }
    }
    return matches.sort((a, b) => b.completedAt.getTime() - a.completedAt.getTime());
  }

  async upsertAuditSubject(record: AuditSubjectRecord): Promise<AuditSubjectRecord> {
    const refOwner = this.#state.auditSubjects.get(record.subjectRef);
    if (refOwner && refOwner.userId !== record.userId) {
      throw new Error("UNIQUE_CONSTRAINT_VIOLATION:audit_subjects.subject_ref");
    }
    for (const [existingRef, existingRow] of this.#state.auditSubjects.entries()) {
      if (existingRow.userId === record.userId && existingRef !== record.subjectRef) {
        this.#state.auditSubjects.delete(existingRef);
      }
    }
    const copy = { ...record };
    this.#state.auditSubjects.set(record.subjectRef, copy);
    return { ...copy };
  }

  async insertAuditSubjectIfAbsent(record: AuditSubjectRecord): Promise<AuditSubjectRecord> {
    for (const existingRow of this.#state.auditSubjects.values()) {
      if (existingRow.userId === record.userId) {
        return { ...existingRow };
      }
    }
    const refOwner = this.#state.auditSubjects.get(record.subjectRef);
    if (refOwner && refOwner.userId !== record.userId) {
      throw new Error("UNIQUE_CONSTRAINT_VIOLATION:audit_subjects.subject_ref");
    }
    const copy = { ...record };
    this.#state.auditSubjects.set(record.subjectRef, copy);
    return { ...copy };
  }

  async findAuditSubjectByUserId(userId: string): Promise<AuditSubjectRecord | null> {
    for (const row of this.#state.auditSubjects.values()) {
      if (row.userId === userId) {
        return { ...row };
      }
    }
    return null;
  }

  async deleteAuditSubjectByUserId(userId: string): Promise<boolean> {
    for (const [subjectRef, row] of this.#state.auditSubjects.entries()) {
      if (row.userId === userId) {
        this.#state.auditSubjects.delete(subjectRef);
        return true;
      }
    }
    return false;
  }

  async appendAdminAuditLog(record: AdminAuditLogRecord): Promise<AdminAuditLogRecord> {
    if (this.#state.adminAuditLog.has(record.auditId)) {
      throw new Error("UNIQUE_CONSTRAINT_VIOLATION:admin_audit_log.audit_id");
    }
    const copy = { ...record };
    this.#state.adminAuditLog.set(record.auditId, copy);
    return { ...copy };
  }

  async listAdminAuditLogs(limit = 100): Promise<AdminAuditLogRecord[]> {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const all = Array.from(this.#state.adminAuditLog.values(), (row) => ({ ...row }));
    all.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return all.slice(0, safeLimit);
  }

  async listAdminAuditLogsBySubjectRef(subjectRef: string): Promise<AdminAuditLogRecord[]> {
    const matches: AdminAuditLogRecord[] = [];
    for (const row of this.#state.adminAuditLog.values()) {
      if (row.subjectRef === subjectRef) {
        matches.push({ ...row });
      }
    }
    return matches.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  }
}

/**
 * Deterministic in-memory ServerDatabasePort with ACID snapshot rollback and serialized row locks.
 */
export class InMemoryServerDatabase implements ServerDatabasePort {
  #state: InMemoryState = createEmptyState();
  #txTail: Promise<void> = Promise.resolve();

  async withTransaction<T>(fn: (tx: DbTransactionPort) => Promise<T>): Promise<T> {
    const previousTail = this.#txTail;
    let releaseLock: () => void = () => {};
    this.#txTail = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });

    await previousTail;
    const workingState = cloneState(this.#state);
    const tx = new InMemoryTransaction(workingState);

    try {
      const result = await fn(tx);
      this.#state = workingState;
      return result;
    } finally {
      releaseLock();
    }
  }

  async close(): Promise<void> {
    // No external sockets to dispose.
  }
}
