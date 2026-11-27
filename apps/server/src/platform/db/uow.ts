import type {
  AdminRole,
  CacheDomain,
  CallerSource,
  CurrencyCode,
  RegionCode,
  TierCode,
} from "@pcr/contracts";

export type UserStatus = "ACTIVE" | "SUSPENDED" | "ERASED";
export type CacheArtifactKind = "TEXT_TRANSLATION" | "DIRECTOR_SCRIPT" | "AUDIO_SLICE";
export type ErasureStatus = "COMPLETED" | "PARTIAL_RETRY_PENDING";

export interface UserRecord {
  readonly userId: string;
  readonly homeRegion: RegionCode;
  readonly status: UserStatus;
  readonly supportCode: string;
  readonly emailHash: string | null;
  readonly emailEnc: string | null;
  readonly createdAt: Date;
  readonly erasedAt: Date | null;
}

export interface SanitizedUserRecord {
  readonly userId: string;
  readonly homeRegion: RegionCode;
  readonly status: UserStatus;
  readonly supportCode: string;
  readonly emailHash: string | null;
  readonly createdAt: Date;
  readonly erasedAt: Date | null;
}

export interface UserKeyRecord {
  readonly userId: string;
  readonly accountScopeHash: string;
  readonly wrappedDekB64: string;
  readonly kmsKeyId: string;
  readonly keyVersion: number;
  readonly createdAt: Date;
}

export interface SessionRecord {
  readonly sessionId: string;
  readonly userId: string;
  readonly refreshTokenHash: string;
  readonly sessionKeyEnc: string;
  readonly revokedAt: Date | null;
  readonly expiresAt: Date;
  readonly createdAt: Date;
}

export interface SanitizedSessionRecord {
  readonly sessionId: string;
  readonly userId: string;
  readonly refreshTokenHash: string;
  readonly revokedAt: Date | null;
  readonly expiresAt: Date;
  readonly createdAt: Date;
}

export interface QuotaBalanceRecord {
  readonly userId: string;
  readonly billingPeriodKey: string;
  readonly tier: TierCode;
  readonly rateVersion: string;
  readonly grantedMc: number;
  readonly usedMc: number;
  readonly adjustmentMc: number;
  readonly updatedAt: Date;
}

export interface VendorUsageRecord {
  readonly usageId: string;
  readonly idempotencyKey: string;
  readonly ephemeralTaskId: string;
  readonly callerSource: CallerSource;
  readonly regionCode: RegionCode;
  readonly stage: string;
  readonly seq: number;
  readonly channel: string;
  readonly providerId: string;
  readonly modelId: string;
  readonly priceVersion: string;
  readonly failoverFrom: string | null;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cachedInputTokens: number;
  readonly billedChars: number;
  readonly billedTokens: number;
  readonly audioDurationMs: number;
  readonly costMicros: number;
  readonly currency: CurrencyCode;
  readonly savedCostMicros: number;
  readonly createdAt: Date;
}

export interface QuotaLedgerRecord {
  readonly entryId: string;
  readonly userId: string;
  readonly billingPeriodKey: string;
  readonly usageId: string | null;
  readonly idempotencyKey: string;
  readonly stage: string;
  readonly deltaMc: number;
  readonly reason: string;
  readonly rateVersion: string;
  readonly createdAt: Date;
}

export interface StreamSessionRecord {
  readonly ephemeralTaskId: string;
  readonly accountScopeHash: string;
  readonly postId: string;
  readonly effectiveCacheDomain: CacheDomain;
  readonly controllerEpoch: number;
  readonly demandRevision: number;
  readonly cloudSynthesisTerminal: boolean;
  readonly handoverPayloadJson: string | null;
  readonly lastEmittedSeq: number;
  readonly expiresAt: Date;
  readonly updatedAt: Date;
}

export interface CacheIndexRecord {
  readonly cacheKey: string;
  readonly cacheDomain: CacheDomain;
  readonly artifactKind: CacheArtifactKind;
  readonly accountScopeHash: string | null;
  readonly objectKey: string;
  readonly providerId: string;
  readonly resolvedVoiceId: string | null;
  readonly audioDurationMs: number;
  readonly audioBytes: number;
  readonly payloadBytes: number;
  readonly serverTextSha256: string;
  readonly audioSha256: string | null;
  readonly expiresAt: Date;
  readonly lastAccessedAt: Date;
  readonly createdAt: Date;
}

export interface ErasureReceiptRecord {
  readonly receiptId: string;
  readonly accountScopeHash: string;
  readonly regionCode: RegionCode;
  readonly status: ErasureStatus;
  readonly destroyedDek: boolean;
  readonly deletedPrivateObjects: number;
  readonly revokedSessions: number;
  readonly completedAt: Date;
}

export interface AuditSubjectRecord {
  readonly subjectRef: string;
  readonly userId: string;
  readonly createdAt: Date;
}

export interface AdminAuditLogRecord {
  readonly auditId: string;
  readonly adminId: string;
  readonly activeRole: AdminRole;
  readonly action: string;
  readonly targetType: string;
  readonly subjectRef: string | null;
  readonly reason: string;
  readonly beforeJson: string | null;
  readonly afterJson: string | null;
  readonly traceId: string;
  readonly createdAt: Date;
}

export interface UserPreferencesRecord {
  readonly userId: string;
  readonly languagePrefsJson: string | null;
  readonly directorPrefsJson: string | null;
  readonly updatedAt: Date;
}

export class SessionAuthError extends Error {
  readonly statusCode = 401;
  readonly errorCode: "AUTH_REVOKED" | "AUTH_UNAUTHENTICATED";

  constructor(errorCode: "AUTH_REVOKED" | "AUTH_UNAUTHENTICATED", message: string) {
    super(message);
    this.name = "SessionAuthError";
    this.errorCode = errorCode;
  }
}

export class PrivateCacheForbiddenError extends Error {
  readonly statusCode = 403;
  readonly errorCode = "PRIVATE_CACHE_FORBIDDEN" as const;

  constructor(message = "Cross-account access to PRIVATE cache artifact is forbidden") {
    super(message);
    this.name = "PrivateCacheForbiddenError";
  }
}

export interface DbTransactionPort {
  createUser(record: UserRecord): Promise<UserRecord>;
  findUserById(userId: string): Promise<UserRecord | null>;
  findUserByEmailHash(emailHash: string): Promise<UserRecord | null>;
  updateUserEmailEnc(userId: string, emailEnc: string): Promise<UserRecord | null>;
  findUserMetadataById(userId: string): Promise<SanitizedUserRecord | null>;
  findUserMetadataBySupportCode(supportCode: string): Promise<SanitizedUserRecord | null>;
  markUserErased(userId: string, erasedAt: Date): Promise<UserRecord | null>;

  insertUserKeyIfAbsent(record: UserKeyRecord): Promise<UserKeyRecord>;
  upsertUserKey(record: UserKeyRecord): Promise<UserKeyRecord>;
  findUserKeyByUserId(userId: string): Promise<UserKeyRecord | null>;
  findUserKeyByAccountScopeHash(accountScopeHash: string): Promise<UserKeyRecord | null>;
  deleteUserKeyByUserId(userId: string): Promise<boolean>;

  createSession(record: SessionRecord): Promise<SessionRecord>;
  findSessionById(sessionId: string): Promise<SessionRecord | null>;
  findSessionMetadataById(sessionId: string): Promise<SanitizedSessionRecord | null>;
  findSessionByRefreshTokenHash(refreshTokenHash: string): Promise<SessionRecord | null>;
  revokeSessionById(sessionId: string, revokedAt: Date): Promise<boolean>;
  revokeAllUserSessions(userId: string, revokedAt: Date): Promise<number>;

  upsertUserPreferences(record: UserPreferencesRecord): Promise<UserPreferencesRecord>;
  findUserPreferences(userId: string): Promise<UserPreferencesRecord | null>;
  deleteUserPreferencesByUserId(userId: string): Promise<boolean>;

  upsertQuotaBalance(record: QuotaBalanceRecord): Promise<QuotaBalanceRecord>;
  lockQuotaBalance(userId: string, billingPeriodKey: string): Promise<QuotaBalanceRecord | null>;
  listQuotaBalancesByUserId(userId: string): Promise<QuotaBalanceRecord[]>;
  updateQuotaBalanceUsage(
    userId: string,
    billingPeriodKey: string,
    usedMc: number,
    adjustmentMc: number,
    updatedAt: Date,
  ): Promise<QuotaBalanceRecord | null>;
  incrementQuotaBalanceAdjustment(
    userId: string,
    billingPeriodKey: string,
    deltaMc: number,
    updatedAt: Date,
  ): Promise<QuotaBalanceRecord | null>;

  insertVendorUsage(record: VendorUsageRecord): Promise<VendorUsageRecord>;
  findVendorUsageByIdempotencyKey(idempotencyKey: string): Promise<VendorUsageRecord | null>;
  listVendorUsageByTask(ephemeralTaskId: string): Promise<VendorUsageRecord[]>;
  listVendorUsageByRegionSince(regionCode: RegionCode, since: Date): Promise<VendorUsageRecord[]>;
  insertQuotaLedgerEntry(record: QuotaLedgerRecord): Promise<QuotaLedgerRecord>;
  findQuotaLedgerByIdempotencyKey(idempotencyKey: string): Promise<QuotaLedgerRecord | null>;
  listQuotaLedgerEntries(userId: string, billingPeriodKey: string): Promise<QuotaLedgerRecord[]>;

  upsertStreamSession(record: StreamSessionRecord): Promise<StreamSessionRecord>;
  findStreamSession(ephemeralTaskId: string): Promise<StreamSessionRecord | null>;
  lockStreamSession(ephemeralTaskId: string): Promise<StreamSessionRecord | null>;
  deleteStreamSessionsByAccountScopeHash(accountScopeHash: string): Promise<number>;

  upsertCacheIndex(record: CacheIndexRecord): Promise<CacheIndexRecord>;
  findCacheIndexByKey(cacheKey: string): Promise<CacheIndexRecord | null>;
  touchCacheIndexAccessed(cacheKey: string, accessedAt: Date): Promise<void>;
  listCacheIndexByDomain(
    cacheDomain: CacheDomain,
    accountScopeHash: string | null,
  ): Promise<CacheIndexRecord[]>;
  deleteCacheIndexByKeys(cacheKeys: string[]): Promise<number>;
  deleteExpiredCacheIndex(now: Date): Promise<CacheIndexRecord[]>;
  deletePrivateCacheIndexByAccountScopeHash(accountScopeHash: string): Promise<CacheIndexRecord[]>;

  insertErasureReceipt(record: ErasureReceiptRecord): Promise<ErasureReceiptRecord>;
  upsertErasureReceipt(record: ErasureReceiptRecord): Promise<ErasureReceiptRecord>;
  findErasureReceiptById(receiptId: string): Promise<ErasureReceiptRecord | null>;
  listErasureReceiptsByAccountScopeHash(accountScopeHash: string): Promise<ErasureReceiptRecord[]>;

  upsertAuditSubject(record: AuditSubjectRecord): Promise<AuditSubjectRecord>;
  insertAuditSubjectIfAbsent(record: AuditSubjectRecord): Promise<AuditSubjectRecord>;
  findAuditSubjectByUserId(userId: string): Promise<AuditSubjectRecord | null>;
  deleteAuditSubjectByUserId(userId: string): Promise<boolean>;

  appendAdminAuditLog(record: AdminAuditLogRecord): Promise<AdminAuditLogRecord>;
  listAdminAuditLogs(limit?: number): Promise<AdminAuditLogRecord[]>;
  listAdminAuditLogsBySubjectRef(subjectRef: string): Promise<AdminAuditLogRecord[]>;
}

export interface ServerDatabasePort {
  withTransaction<T>(fn: (tx: DbTransactionPort) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}
