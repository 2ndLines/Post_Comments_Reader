import type {
  AdminRole,
  CacheDomain,
  CallerSource,
  CurrencyCode,
  RegionCode,
  TierCode,
} from "@pcr/contracts";
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool, type PoolConfig } from "pg";
import {
  adminAuditLog,
  auditSubjects,
  cacheIndex,
  erasureReceipts,
  quotaBalances,
  quotaLedger,
  schema,
  sessions,
  streamSessions,
  userKeys,
  userPreferences,
  users,
  vendorUsage,
} from "./schema.ts";
import {
  type AdminAuditLogRecord,
  type AuditSubjectRecord,
  type CacheArtifactKind,
  type CacheIndexRecord,
  type DbTransactionPort,
  type ErasureReceiptRecord,
  type ErasureStatus,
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
  type UserStatus,
  type VendorUsageRecord,
} from "./uow.ts";

type DrizzleDb = NodePgDatabase<typeof schema>;
type DrizzleTx = Parameters<Parameters<DrizzleDb["transaction"]>[0]>[0];

function mapUserRow(row: typeof users.$inferSelect): UserRecord {
  return {
    userId: row.userId,
    homeRegion: row.homeRegion as RegionCode,
    status: row.status as UserStatus,
    supportCode: row.supportCode,
    emailHash: row.emailHash,
    emailEnc: row.emailEnc,
    createdAt: row.createdAt,
    erasedAt: row.erasedAt,
  };
}

function mapQuotaBalanceRow(row: typeof quotaBalances.$inferSelect): QuotaBalanceRecord {
  return {
    userId: row.userId,
    billingPeriodKey: row.billingPeriodKey,
    tier: row.tier as TierCode,
    rateVersion: row.rateVersion,
    grantedMc: row.grantedMc,
    usedMc: row.usedMc,
    adjustmentMc: row.adjustmentMc,
    updatedAt: row.updatedAt,
  };
}

function mapVendorUsageRow(row: typeof vendorUsage.$inferSelect): VendorUsageRecord {
  return {
    usageId: row.usageId,
    idempotencyKey: row.idempotencyKey,
    ephemeralTaskId: row.ephemeralTaskId,
    callerSource: row.callerSource as CallerSource,
    regionCode: row.regionCode as RegionCode,
    stage: row.stage,
    seq: row.seq,
    channel: row.channel,
    providerId: row.providerId,
    modelId: row.modelId,
    priceVersion: row.priceVersion,
    failoverFrom: row.failoverFrom,
    inputTokens: row.inputTokens,
    outputTokens: row.outputTokens,
    cachedInputTokens: row.cachedInputTokens,
    billedChars: row.billedChars,
    billedTokens: row.billedTokens,
    audioDurationMs: row.audioDurationMs,
    costMicros: row.costMicros,
    currency: row.currency as CurrencyCode,
    savedCostMicros: row.savedCostMicros,
    createdAt: row.createdAt,
  };
}

function mapStreamSessionRow(row: typeof streamSessions.$inferSelect): StreamSessionRecord {
  return {
    ephemeralTaskId: row.ephemeralTaskId,
    accountScopeHash: row.accountScopeHash,
    postId: row.postId,
    effectiveCacheDomain: row.effectiveCacheDomain as CacheDomain,
    controllerEpoch: row.controllerEpoch,
    demandRevision: row.demandRevision,
    cloudSynthesisTerminal: row.cloudSynthesisTerminal,
    handoverPayloadJson: row.handoverPayloadJson,
    lastEmittedSeq: row.lastEmittedSeq,
    expiresAt: row.expiresAt,
    updatedAt: row.updatedAt,
  };
}

function mapCacheIndexRow(row: typeof cacheIndex.$inferSelect): CacheIndexRecord {
  return {
    cacheKey: row.cacheKey,
    cacheDomain: row.cacheDomain as CacheDomain,
    artifactKind: row.artifactKind as CacheArtifactKind,
    accountScopeHash: row.accountScopeHash,
    objectKey: row.objectKey,
    providerId: row.providerId,
    resolvedVoiceId: row.resolvedVoiceId,
    audioDurationMs: row.audioDurationMs,
    audioBytes: row.audioBytes,
    payloadBytes: row.payloadBytes,
    serverTextSha256: row.serverTextSha256,
    audioSha256: row.audioSha256,
    expiresAt: row.expiresAt,
    lastAccessedAt: row.lastAccessedAt,
    createdAt: row.createdAt,
  };
}

function mapErasureReceiptRow(row: typeof erasureReceipts.$inferSelect): ErasureReceiptRecord {
  return {
    receiptId: row.receiptId,
    accountScopeHash: row.accountScopeHash,
    regionCode: row.regionCode as RegionCode,
    status: row.status as ErasureStatus,
    destroyedDek: row.destroyedDek,
    deletedPrivateObjects: row.deletedPrivateObjects,
    revokedSessions: row.revokedSessions,
    completedAt: row.completedAt,
  };
}

function mapAdminAuditLogRow(row: typeof adminAuditLog.$inferSelect): AdminAuditLogRecord {
  return {
    auditId: row.auditId,
    adminId: row.adminId,
    activeRole: row.activeRole as AdminRole,
    action: row.action,
    targetType: row.targetType,
    subjectRef: row.subjectRef,
    reason: row.reason,
    beforeJson: row.beforeJson,
    afterJson: row.afterJson,
    traceId: row.traceId,
    createdAt: row.createdAt,
  };
}

class PostgresTransaction implements DbTransactionPort {
  readonly #tx: DrizzleTx;

  constructor(tx: DrizzleTx) {
    this.#tx = tx;
  }

  async createUser(record: UserRecord): Promise<UserRecord> {
    const rows = await this.#tx.insert(users).values(record).returning();
    const inserted = rows[0];
    if (!inserted) {
      throw new Error("DB_INSERT_FAILED:users");
    }
    return mapUserRow(inserted);
  }

  async findUserById(userId: string): Promise<UserRecord | null> {
    const rows = await this.#tx.select().from(users).where(eq(users.userId, userId)).limit(1);
    return rows[0] ? mapUserRow(rows[0]) : null;
  }

  async findUserByEmailHash(emailHash: string): Promise<UserRecord | null> {
    const rows = await this.#tx.select().from(users).where(eq(users.emailHash, emailHash)).limit(1);
    return rows[0] ? mapUserRow(rows[0]) : null;
  }

  async updateUserEmailEnc(userId: string, emailEnc: string): Promise<UserRecord | null> {
    const rows = await this.#tx
      .update(users)
      .set({ emailEnc })
      .where(eq(users.userId, userId))
      .returning();
    return rows[0] ? mapUserRow(rows[0]) : null;
  }

  async findUserMetadataById(userId: string): Promise<SanitizedUserRecord | null> {
    const rows = await this.#tx
      .select({
        userId: users.userId,
        homeRegion: users.homeRegion,
        status: users.status,
        supportCode: users.supportCode,
        emailHash: users.emailHash,
        createdAt: users.createdAt,
        erasedAt: users.erasedAt,
      })
      .from(users)
      .where(eq(users.userId, userId))
      .limit(1);
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      userId: row.userId,
      homeRegion: row.homeRegion as RegionCode,
      status: row.status as UserStatus,
      supportCode: row.supportCode,
      emailHash: row.emailHash,
      createdAt: row.createdAt,
      erasedAt: row.erasedAt,
    };
  }

  async findUserMetadataBySupportCode(supportCode: string): Promise<SanitizedUserRecord | null> {
    const rows = await this.#tx
      .select({
        userId: users.userId,
        homeRegion: users.homeRegion,
        status: users.status,
        supportCode: users.supportCode,
        emailHash: users.emailHash,
        createdAt: users.createdAt,
        erasedAt: users.erasedAt,
      })
      .from(users)
      .where(eq(users.supportCode, supportCode))
      .limit(1);
    const row = rows[0];
    if (!row) {
      return null;
    }
    return {
      userId: row.userId,
      homeRegion: row.homeRegion as RegionCode,
      status: row.status as UserStatus,
      supportCode: row.supportCode,
      emailHash: row.emailHash,
      createdAt: row.createdAt,
      erasedAt: row.erasedAt,
    };
  }

  async markUserErased(userId: string, erasedAt: Date): Promise<UserRecord | null> {
    const rows = await this.#tx
      .update(users)
      .set({
        status: "ERASED",
        emailEnc: null,
        emailHash: null,
        erasedAt: sql<Date>`COALESCE(${users.erasedAt}, ${erasedAt})`,
      })
      .where(eq(users.userId, userId))
      .returning();
    return rows[0] ? mapUserRow(rows[0]) : null;
  }

  async insertUserKeyIfAbsent(record: UserKeyRecord): Promise<UserKeyRecord> {
    // No conflict target: a racing first-time insert can trip the account_scope_hash unique
    // index before the user_id arbiter, which ON CONFLICT (user_id) would surface as 23505.
    // A conflict that belongs to another user still fails below (no row for this userId).
    await this.#tx.insert(userKeys).values(record).onConflictDoNothing();
    const committed = await this.findUserKeyByUserId(record.userId);
    if (!committed) {
      throw new Error("DB_INSERT_FAILED:user_keys");
    }
    return committed;
  }

  async upsertUserKey(record: UserKeyRecord): Promise<UserKeyRecord> {
    const rows = await this.#tx
      .insert(userKeys)
      .values(record)
      .onConflictDoUpdate({
        target: userKeys.userId,
        set: {
          accountScopeHash: record.accountScopeHash,
          wrappedDekB64: record.wrappedDekB64,
          kmsKeyId: record.kmsKeyId,
          keyVersion: record.keyVersion,
        },
      })
      .returning();
    const row = rows[0];
    if (!row) {
      throw new Error("DB_UPSERT_FAILED:user_keys");
    }
    return row;
  }

  async findUserKeyByUserId(userId: string): Promise<UserKeyRecord | null> {
    const rows = await this.#tx.select().from(userKeys).where(eq(userKeys.userId, userId)).limit(1);
    return rows[0] ?? null;
  }

  async findUserKeyByAccountScopeHash(accountScopeHash: string): Promise<UserKeyRecord | null> {
    const rows = await this.#tx
      .select()
      .from(userKeys)
      .where(eq(userKeys.accountScopeHash, accountScopeHash))
      .limit(1);
    return rows[0] ?? null;
  }

  async deleteUserKeyByUserId(userId: string): Promise<boolean> {
    const rows = await this.#tx
      .delete(userKeys)
      .where(eq(userKeys.userId, userId))
      .returning({ userId: userKeys.userId });
    return rows.length > 0;
  }

  async createSession(record: SessionRecord): Promise<SessionRecord> {
    const rows = await this.#tx.insert(sessions).values(record).returning();
    const row = rows[0];
    if (!row) {
      throw new Error("DB_INSERT_FAILED:sessions");
    }
    return row;
  }

  async findSessionById(sessionId: string): Promise<SessionRecord | null> {
    const rows = await this.#tx
      .select()
      .from(sessions)
      .where(eq(sessions.sessionId, sessionId))
      .limit(1);
    return rows[0] ?? null;
  }

  async findSessionMetadataById(sessionId: string): Promise<SanitizedSessionRecord | null> {
    const rows = await this.#tx
      .select({
        sessionId: sessions.sessionId,
        userId: sessions.userId,
        refreshTokenHash: sessions.refreshTokenHash,
        revokedAt: sessions.revokedAt,
        expiresAt: sessions.expiresAt,
        createdAt: sessions.createdAt,
      })
      .from(sessions)
      .where(eq(sessions.sessionId, sessionId))
      .limit(1);
    return rows[0] ?? null;
  }

  async findSessionByRefreshTokenHash(refreshTokenHash: string): Promise<SessionRecord | null> {
    const rows = await this.#tx
      .select()
      .from(sessions)
      .where(eq(sessions.refreshTokenHash, refreshTokenHash))
      .limit(1);
    return rows[0] ?? null;
  }

  async revokeSessionById(sessionId: string, revokedAt: Date): Promise<boolean> {
    const rows = await this.#tx
      .update(sessions)
      .set({ revokedAt })
      .where(and(eq(sessions.sessionId, sessionId), isNull(sessions.revokedAt)))
      .returning({ sessionId: sessions.sessionId });
    return rows.length > 0;
  }

  async revokeAllUserSessions(userId: string, revokedAt: Date): Promise<number> {
    const rows = await this.#tx
      .update(sessions)
      .set({ revokedAt })
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
      .returning({ sessionId: sessions.sessionId });
    return rows.length;
  }

  async upsertUserPreferences(record: UserPreferencesRecord): Promise<UserPreferencesRecord> {
    const rows = await this.#tx
      .insert(userPreferences)
      .values(record)
      .onConflictDoUpdate({
        target: userPreferences.userId,
        set: {
          languagePrefsJson: record.languagePrefsJson,
          directorPrefsJson: record.directorPrefsJson,
          updatedAt: record.updatedAt,
        },
      })
      .returning();
    const row = rows[0];
    if (!row) {
      throw new Error("DB_UPSERT_FAILED:user_preferences");
    }
    return row;
  }

  async findUserPreferences(userId: string): Promise<UserPreferencesRecord | null> {
    const rows = await this.#tx
      .select()
      .from(userPreferences)
      .where(eq(userPreferences.userId, userId))
      .limit(1);
    return rows[0] ?? null;
  }

  async deleteUserPreferencesByUserId(userId: string): Promise<boolean> {
    const rows = await this.#tx
      .delete(userPreferences)
      .where(eq(userPreferences.userId, userId))
      .returning({ userId: userPreferences.userId });
    return rows.length > 0;
  }

  async upsertQuotaBalance(record: QuotaBalanceRecord): Promise<QuotaBalanceRecord> {
    const rows = await this.#tx
      .insert(quotaBalances)
      .values(record)
      .onConflictDoUpdate({
        target: [quotaBalances.userId, quotaBalances.billingPeriodKey],
        set: {
          tier: record.tier,
          rateVersion: record.rateVersion,
          grantedMc: record.grantedMc,
          usedMc: record.usedMc,
          adjustmentMc: record.adjustmentMc,
          updatedAt: record.updatedAt,
        },
      })
      .returning();
    const row = rows[0];
    if (!row) {
      throw new Error("DB_UPSERT_FAILED:quota_balances");
    }
    return mapQuotaBalanceRow(row);
  }

  async lockQuotaBalance(
    userId: string,
    billingPeriodKey: string,
  ): Promise<QuotaBalanceRecord | null> {
    const rows = await this.#tx
      .select()
      .from(quotaBalances)
      .where(
        and(eq(quotaBalances.userId, userId), eq(quotaBalances.billingPeriodKey, billingPeriodKey)),
      )
      .for("update")
      .limit(1);
    return rows[0] ? mapQuotaBalanceRow(rows[0]) : null;
  }

  async listQuotaBalancesByUserId(userId: string): Promise<QuotaBalanceRecord[]> {
    const rows = await this.#tx
      .select()
      .from(quotaBalances)
      .where(eq(quotaBalances.userId, userId))
      .orderBy(desc(quotaBalances.updatedAt));
    return rows.map(mapQuotaBalanceRow);
  }

  async updateQuotaBalanceUsage(
    userId: string,
    billingPeriodKey: string,
    usedMc: number,
    adjustmentMc: number,
    updatedAt: Date,
  ): Promise<QuotaBalanceRecord | null> {
    const rows = await this.#tx
      .update(quotaBalances)
      .set({ usedMc, adjustmentMc, updatedAt })
      .where(
        and(eq(quotaBalances.userId, userId), eq(quotaBalances.billingPeriodKey, billingPeriodKey)),
      )
      .returning();
    return rows[0] ? mapQuotaBalanceRow(rows[0]) : null;
  }

  async incrementQuotaBalanceAdjustment(
    userId: string,
    billingPeriodKey: string,
    deltaMc: number,
    updatedAt: Date,
  ): Promise<QuotaBalanceRecord | null> {
    const rows = await this.#tx
      .update(quotaBalances)
      .set({
        adjustmentMc: sql`${quotaBalances.adjustmentMc} + ${deltaMc}`,
        updatedAt,
      })
      .where(
        and(eq(quotaBalances.userId, userId), eq(quotaBalances.billingPeriodKey, billingPeriodKey)),
      )
      .returning();
    return rows[0] ? mapQuotaBalanceRow(rows[0]) : null;
  }

  async insertVendorUsage(record: VendorUsageRecord): Promise<VendorUsageRecord> {
    const rows = await this.#tx.insert(vendorUsage).values(record).returning();
    const row = rows[0];
    if (!row) {
      throw new Error("DB_INSERT_FAILED:vendor_usage");
    }
    return mapVendorUsageRow(row);
  }

  async findVendorUsageByIdempotencyKey(idempotencyKey: string): Promise<VendorUsageRecord | null> {
    const rows = await this.#tx
      .select()
      .from(vendorUsage)
      .where(eq(vendorUsage.idempotencyKey, idempotencyKey))
      .limit(1);
    return rows[0] ? mapVendorUsageRow(rows[0]) : null;
  }

  async listVendorUsageByTask(ephemeralTaskId: string): Promise<VendorUsageRecord[]> {
    const rows = await this.#tx
      .select()
      .from(vendorUsage)
      .where(eq(vendorUsage.ephemeralTaskId, ephemeralTaskId))
      .orderBy(asc(vendorUsage.seq), asc(vendorUsage.createdAt));
    return rows.map(mapVendorUsageRow);
  }

  async listVendorUsageByRegionSince(
    regionCode: RegionCode,
    since: Date,
  ): Promise<VendorUsageRecord[]> {
    const rows = await this.#tx
      .select()
      .from(vendorUsage)
      .where(and(eq(vendorUsage.regionCode, regionCode), gte(vendorUsage.createdAt, since)))
      .orderBy(asc(vendorUsage.createdAt));
    return rows.map(mapVendorUsageRow);
  }

  async insertQuotaLedgerEntry(record: QuotaLedgerRecord): Promise<QuotaLedgerRecord> {
    const rows = await this.#tx.insert(quotaLedger).values(record).returning();
    const row = rows[0];
    if (!row) {
      throw new Error("DB_INSERT_FAILED:quota_ledger");
    }
    return row;
  }

  async findQuotaLedgerByIdempotencyKey(idempotencyKey: string): Promise<QuotaLedgerRecord | null> {
    const rows = await this.#tx
      .select()
      .from(quotaLedger)
      .where(eq(quotaLedger.idempotencyKey, idempotencyKey))
      .limit(1);
    return rows[0] ?? null;
  }

  async listQuotaLedgerEntries(
    userId: string,
    billingPeriodKey: string,
  ): Promise<QuotaLedgerRecord[]> {
    return this.#tx
      .select()
      .from(quotaLedger)
      .where(
        and(eq(quotaLedger.userId, userId), eq(quotaLedger.billingPeriodKey, billingPeriodKey)),
      )
      .orderBy(asc(quotaLedger.createdAt));
  }

  async upsertStreamSession(record: StreamSessionRecord): Promise<StreamSessionRecord> {
    const rows = await this.#tx
      .insert(streamSessions)
      .values(record)
      .onConflictDoUpdate({
        target: streamSessions.ephemeralTaskId,
        set: {
          controllerEpoch: record.controllerEpoch,
          demandRevision: record.demandRevision,
          cloudSynthesisTerminal: record.cloudSynthesisTerminal,
          handoverPayloadJson: record.handoverPayloadJson,
          lastEmittedSeq: record.lastEmittedSeq,
          expiresAt: record.expiresAt,
          updatedAt: record.updatedAt,
        },
      })
      .returning();
    const row = rows[0];
    if (!row) {
      throw new Error("DB_UPSERT_FAILED:stream_sessions");
    }
    return mapStreamSessionRow(row);
  }

  async findStreamSession(ephemeralTaskId: string): Promise<StreamSessionRecord | null> {
    const rows = await this.#tx
      .select()
      .from(streamSessions)
      .where(eq(streamSessions.ephemeralTaskId, ephemeralTaskId))
      .limit(1);
    return rows[0] ? mapStreamSessionRow(rows[0]) : null;
  }

  async lockStreamSession(ephemeralTaskId: string): Promise<StreamSessionRecord | null> {
    const rows = await this.#tx
      .select()
      .from(streamSessions)
      .where(eq(streamSessions.ephemeralTaskId, ephemeralTaskId))
      .for("update")
      .limit(1);
    return rows[0] ? mapStreamSessionRow(rows[0]) : null;
  }

  async deleteStreamSessionsByAccountScopeHash(accountScopeHash: string): Promise<number> {
    const rows = await this.#tx
      .delete(streamSessions)
      .where(eq(streamSessions.accountScopeHash, accountScopeHash))
      .returning({ ephemeralTaskId: streamSessions.ephemeralTaskId });
    return rows.length;
  }

  async upsertCacheIndex(record: CacheIndexRecord): Promise<CacheIndexRecord> {
    const ownershipGuard =
      record.accountScopeHash === null
        ? sql`${cacheIndex.cacheDomain} = ${record.cacheDomain} AND ${cacheIndex.accountScopeHash} IS NULL`
        : sql`${cacheIndex.cacheDomain} = ${record.cacheDomain} AND ${cacheIndex.accountScopeHash} = ${record.accountScopeHash}`;
    const rows = await this.#tx
      .insert(cacheIndex)
      .values(record)
      .onConflictDoUpdate({
        target: cacheIndex.cacheKey,
        set: {
          objectKey: record.objectKey,
          providerId: record.providerId,
          resolvedVoiceId: record.resolvedVoiceId,
          audioDurationMs: record.audioDurationMs,
          audioBytes: record.audioBytes,
          payloadBytes: record.payloadBytes,
          serverTextSha256: record.serverTextSha256,
          audioSha256: record.audioSha256,
          expiresAt: record.expiresAt,
          lastAccessedAt: record.lastAccessedAt,
        },
        setWhere: ownershipGuard,
      })
      .returning();
    const row = rows[0];
    if (!row) {
      throw new PrivateCacheForbiddenError(
        "Cannot overwrite existing cache key belonging to another domain or account",
      );
    }
    return mapCacheIndexRow(row);
  }

  async findCacheIndexByKey(cacheKey: string): Promise<CacheIndexRecord | null> {
    const rows = await this.#tx
      .select()
      .from(cacheIndex)
      .where(eq(cacheIndex.cacheKey, cacheKey))
      .limit(1);
    return rows[0] ? mapCacheIndexRow(rows[0]) : null;
  }

  async touchCacheIndexAccessed(cacheKey: string, accessedAt: Date): Promise<void> {
    await this.#tx
      .update(cacheIndex)
      .set({ lastAccessedAt: accessedAt })
      .where(eq(cacheIndex.cacheKey, cacheKey));
  }

  async listCacheIndexByDomain(
    cacheDomain: CacheDomain,
    accountScopeHash: string | null,
  ): Promise<CacheIndexRecord[]> {
    const scopeFilter =
      accountScopeHash === null
        ? isNull(cacheIndex.accountScopeHash)
        : eq(cacheIndex.accountScopeHash, accountScopeHash);
    const rows = await this.#tx
      .select()
      .from(cacheIndex)
      .where(and(eq(cacheIndex.cacheDomain, cacheDomain), scopeFilter))
      .orderBy(asc(cacheIndex.lastAccessedAt));
    return rows.map(mapCacheIndexRow);
  }

  async deleteCacheIndexByKeys(cacheKeys: string[]): Promise<number> {
    if (cacheKeys.length === 0) {
      return 0;
    }
    const rows = await this.#tx
      .delete(cacheIndex)
      .where(inArray(cacheIndex.cacheKey, cacheKeys))
      .returning({ cacheKey: cacheIndex.cacheKey });
    return rows.length;
  }

  async deleteExpiredCacheIndex(now: Date): Promise<CacheIndexRecord[]> {
    const rows = await this.#tx
      .delete(cacheIndex)
      .where(lte(cacheIndex.expiresAt, now))
      .returning();
    return rows.map(mapCacheIndexRow);
  }

  async deletePrivateCacheIndexByAccountScopeHash(
    accountScopeHash: string,
  ): Promise<CacheIndexRecord[]> {
    const rows = await this.#tx
      .delete(cacheIndex)
      .where(
        and(
          eq(cacheIndex.cacheDomain, "PRIVATE"),
          eq(cacheIndex.accountScopeHash, accountScopeHash),
        ),
      )
      .returning();
    return rows.map(mapCacheIndexRow);
  }

  async insertErasureReceipt(record: ErasureReceiptRecord): Promise<ErasureReceiptRecord> {
    const rows = await this.#tx.insert(erasureReceipts).values(record).returning();
    const row = rows[0];
    if (!row) {
      throw new Error("DB_INSERT_FAILED:erasure_receipts");
    }
    return mapErasureReceiptRow(row);
  }

  async upsertErasureReceipt(record: ErasureReceiptRecord): Promise<ErasureReceiptRecord> {
    const rows = await this.#tx
      .insert(erasureReceipts)
      .values(record)
      .onConflictDoUpdate({
        target: erasureReceipts.receiptId,
        set: {
          status: record.status,
          destroyedDek: record.destroyedDek,
          deletedPrivateObjects: record.deletedPrivateObjects,
          revokedSessions: record.revokedSessions,
          completedAt: record.completedAt,
        },
      })
      .returning();
    const row = rows[0];
    if (!row) {
      throw new Error("DB_UPSERT_FAILED:erasure_receipts");
    }
    return mapErasureReceiptRow(row);
  }

  async findErasureReceiptById(receiptId: string): Promise<ErasureReceiptRecord | null> {
    const rows = await this.#tx
      .select()
      .from(erasureReceipts)
      .where(eq(erasureReceipts.receiptId, receiptId))
      .limit(1);
    return rows[0] ? mapErasureReceiptRow(rows[0]) : null;
  }

  async listErasureReceiptsByAccountScopeHash(
    accountScopeHash: string,
  ): Promise<ErasureReceiptRecord[]> {
    const rows = await this.#tx
      .select()
      .from(erasureReceipts)
      .where(eq(erasureReceipts.accountScopeHash, accountScopeHash))
      .orderBy(desc(erasureReceipts.completedAt));
    return rows.map(mapErasureReceiptRow);
  }

  async upsertAuditSubject(record: AuditSubjectRecord): Promise<AuditSubjectRecord> {
    const rows = await this.#tx
      .insert(auditSubjects)
      .values(record)
      .onConflictDoUpdate({
        target: auditSubjects.userId,
        set: { subjectRef: record.subjectRef },
      })
      .returning();
    const row = rows[0];
    if (!row) {
      throw new Error("DB_UPSERT_FAILED:audit_subjects");
    }
    return row;
  }

  async insertAuditSubjectIfAbsent(record: AuditSubjectRecord): Promise<AuditSubjectRecord> {
    const inserted = await this.#tx
      .insert(auditSubjects)
      .values(record)
      // Untargeted: audit_subjects has two unique keys (subject_ref PK, user_id). A racing
      // insert of the same subject could trip the PK before the user_id arbiter and raise.
      .onConflictDoNothing()
      .returning();
    if (inserted[0]) {
      return inserted[0];
    }
    const existing = await this.findAuditSubjectByUserId(record.userId);
    if (!existing) {
      throw new Error("DB_INSERT_FAILED:audit_subjects");
    }
    return existing;
  }

  async findAuditSubjectByUserId(userId: string): Promise<AuditSubjectRecord | null> {
    const rows = await this.#tx
      .select()
      .from(auditSubjects)
      .where(eq(auditSubjects.userId, userId))
      .limit(1);
    return rows[0] ?? null;
  }

  async deleteAuditSubjectByUserId(userId: string): Promise<boolean> {
    const rows = await this.#tx
      .delete(auditSubjects)
      .where(eq(auditSubjects.userId, userId))
      .returning({ subjectRef: auditSubjects.subjectRef });
    return rows.length > 0;
  }

  async appendAdminAuditLog(record: AdminAuditLogRecord): Promise<AdminAuditLogRecord> {
    const rows = await this.#tx.insert(adminAuditLog).values(record).returning();
    const row = rows[0];
    if (!row) {
      throw new Error("DB_INSERT_FAILED:admin_audit_log");
    }
    return mapAdminAuditLogRow(row);
  }

  async listAdminAuditLogs(limit = 100): Promise<AdminAuditLogRecord[]> {
    const safeLimit = Math.max(1, Math.min(500, Math.floor(limit)));
    const rows = await this.#tx
      .select()
      .from(adminAuditLog)
      .orderBy(desc(adminAuditLog.createdAt))
      .limit(safeLimit);
    return rows.map(mapAdminAuditLogRow);
  }

  async listAdminAuditLogsBySubjectRef(subjectRef: string): Promise<AdminAuditLogRecord[]> {
    const rows = await this.#tx
      .select()
      .from(adminAuditLog)
      .where(eq(adminAuditLog.subjectRef, subjectRef))
      .orderBy(asc(adminAuditLog.createdAt));
    return rows.map(mapAdminAuditLogRow);
  }
}

export interface PostgresDatabaseOptions {
  readonly connectionString: string;
  readonly maxConnections?: number;
  readonly idleTimeoutMs?: number;
  readonly connectionTimeoutMs?: number;
}

/**
 * Production PostgreSQL + Drizzle ORM database adapter.
 * Connects strictly to an already-migrated schema; NEVER executes DDL during app boot.
 */
export class PostgresServerDatabase implements ServerDatabasePort {
  readonly #pool: Pool;
  readonly #db: DrizzleDb;

  constructor(pool: Pool) {
    this.#pool = pool;
    this.#db = drizzle(pool, { schema });
  }

  static fromConfig(options: PostgresDatabaseOptions): PostgresServerDatabase {
    const poolConfig: PoolConfig = {
      connectionString: options.connectionString,
      max: options.maxConnections ?? 10,
      idleTimeoutMillis: options.idleTimeoutMs ?? 30_000,
      connectionTimeoutMillis: options.connectionTimeoutMs ?? 5_000,
    };
    return new PostgresServerDatabase(new Pool(poolConfig));
  }

  async withTransaction<T>(fn: (tx: DbTransactionPort) => Promise<T>): Promise<T> {
    return this.#db.transaction(async (pgTx) => fn(new PostgresTransaction(pgTx)));
  }

  async close(): Promise<void> {
    await this.#pool.end();
  }
}
