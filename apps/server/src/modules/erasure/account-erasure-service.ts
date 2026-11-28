import crypto from "node:crypto";
import type { RegionCode } from "@pcr/contracts";
import {
  type ErasureReceiptRecord,
  type ServerDatabasePort,
  SessionAuthError,
  type SessionRecord,
} from "../../platform/db/uow.ts";
import type { EnvelopeEncryptionService } from "../../platform/kms/envelope-kms.ts";
import type { DualDomainCacheRepository } from "../../platform/storage/dual-domain-object-store.ts";

export type ErasureReceipt = ErasureReceiptRecord;

export interface EraseAccountInput {
  readonly userId: string;
  readonly regionCode: RegionCode;
  readonly fallbackAccountScopeHash?: string;
}

export interface AccountErasureServiceDeps {
  readonly db: ServerDatabasePort;
  readonly kms: EnvelopeEncryptionService;
  readonly cacheRepo: DualDomainCacheRepository;
  readonly deriveAccountScopeHash?: (userId: string) => string;
  readonly onAccountErased?: (userId: string) => Promise<void> | void;
  readonly nowMs?: () => number;
}

interface CompletedPrepResult {
  readonly alreadyCompleted: true;
  readonly accountScopeHash: string;
  readonly existingReceipt: ErasureReceipt;
}

interface ActivePrepResult {
  readonly alreadyCompleted: false;
  readonly accountScopeHash: string;
  readonly receiptId: string;
  readonly revokedSessions: number;
  readonly destroyedDek: boolean;
}

type ErasurePrepResult = CompletedPrepResult | ActivePrepResult;

/**
 * Verifies that a session exists, belongs to an active (non-SUSPENDED, non-ERASED) account,
 * has not been revoked, and has not expired.
 */
export async function verifyActiveSession(
  db: ServerDatabasePort,
  sessionId: string,
  nowEpochMs: number = Date.now(),
): Promise<SessionRecord> {
  const result = await db.withTransaction(async (tx) => {
    const session = await tx.findSessionById(sessionId);
    if (!session) {
      return { session: null, userStatus: null };
    }
    const user = await tx.findUserById(session.userId);
    return { session, userStatus: user?.status ?? null };
  });

  if (!result.session || result.userStatus === null) {
    throw new SessionAuthError("AUTH_UNAUTHENTICATED", "Session or account not found");
  }
  if (
    result.session.revokedAt !== null ||
    result.userStatus === "ERASED" ||
    result.userStatus === "SUSPENDED"
  ) {
    throw new SessionAuthError("AUTH_REVOKED", "Session or account has been revoked");
  }
  if (result.session.expiresAt.getTime() <= nowEpochMs) {
    throw new SessionAuthError("AUTH_UNAUTHENTICATED", "Session has expired");
  }
  return result.session;
}

export class AccountErasureService {
  readonly #db: ServerDatabasePort;
  readonly #kms: EnvelopeEncryptionService;
  readonly #cacheRepo: DualDomainCacheRepository;
  readonly #deriveAccountScopeHash: ((userId: string) => string) | undefined;
  readonly #onAccountErased: ((userId: string) => Promise<void> | void) | undefined;
  readonly #nowMs: () => number;

  constructor(deps: AccountErasureServiceDeps) {
    this.#db = deps.db;
    this.#kms = deps.kms;
    this.#cacheRepo = deps.cacheRepo;
    this.#deriveAccountScopeHash = deps.deriveAccountScopeHash;
    this.#onAccountErased = deps.onAccountErased;
    this.#nowMs = deps.nowMs ?? (() => Date.now());
  }

  async eraseAccount(input: EraseAccountInput): Promise<ErasureReceipt> {
    const nowDate = new Date(this.#nowMs());
    const prep = await this.#prepareErasureInTx(input, nowDate);

    // Immediate in-process cryptographic erasure of cached DEK bytes
    this.#kms.evictUserDek(input.userId);
    this.#kms.evictAccountScopeDek(prep.accountScopeHash);
    await this.#onAccountErased?.(input.userId);

    if (prep.alreadyCompleted) {
      await this.#cacheRepo.purgePrivateAccount(prep.accountScopeHash);
      return prep.existingReceipt;
    }

    return this.#purgeAndFinalizeReceipt(prep, input.regionCode, nowDate);
  }

  async #prepareErasureInTx(input: EraseAccountInput, nowDate: Date): Promise<ErasurePrepResult> {
    return this.#db.withTransaction(async (tx) => {
      const user = await tx.findUserById(input.userId);
      if (!user) {
        throw new Error("ERASURE_USER_NOT_FOUND");
      }

      const userKey = await tx.findUserKeyByUserId(input.userId);
      const accountScopeHash =
        userKey?.accountScopeHash ??
        input.fallbackAccountScopeHash ??
        this.#deriveAccountScopeHash?.(input.userId) ??
        null;
      if (!accountScopeHash) {
        throw new Error("ERASURE_ACCOUNT_SCOPE_NOT_FOUND");
      }

      const existingReceipts = await tx.listErasureReceiptsByAccountScopeHash(accountScopeHash);
      const completedReceipt = existingReceipts.find((row) => row.status === "COMPLETED");
      if (user.status === "ERASED" && completedReceipt) {
        return {
          alreadyCompleted: true,
          accountScopeHash,
          existingReceipt: completedReceipt,
        };
      }

      const pendingReceipt = existingReceipts.find((row) => row.status === "PARTIAL_RETRY_PENDING");
      const revokedNow = await tx.revokeAllUserSessions(input.userId, nowDate);
      const destroyedNow = await tx.deleteUserKeyByUserId(input.userId);
      await tx.deleteUserPreferencesByUserId(input.userId);
      await tx.deleteStreamSessionsByAccountScopeHash(accountScopeHash);
      await tx.deleteAuditSubjectByUserId(input.userId);
      await tx.markUserErased(input.userId, nowDate);

      return {
        alreadyCompleted: false,
        accountScopeHash,
        receiptId: pendingReceipt?.receiptId ?? `erc_${crypto.randomUUID()}`,
        revokedSessions: (pendingReceipt?.revokedSessions ?? 0) + revokedNow,
        destroyedDek:
          destroyedNow || (pendingReceipt?.destroyedDek ?? false) || user.status === "ERASED",
      };
    });
  }

  async #purgeAndFinalizeReceipt(
    prep: ActivePrepResult,
    regionCode: RegionCode,
    completedAt: Date,
  ): Promise<ErasureReceipt> {
    try {
      const purgeResult = await this.#cacheRepo.purgePrivateAccount(prep.accountScopeHash);
      const completedReceipt: ErasureReceipt = {
        receiptId: prep.receiptId,
        accountScopeHash: prep.accountScopeHash,
        regionCode,
        status: "COMPLETED",
        destroyedDek: prep.destroyedDek,
        deletedPrivateObjects: Math.max(
          purgeResult.deletedObjectCount,
          purgeResult.deletedIndexCount,
        ),
        revokedSessions: prep.revokedSessions,
        completedAt,
      };
      return this.#db.withTransaction((tx) => tx.upsertErasureReceipt(completedReceipt));
    } catch {
      const pendingReceipt: ErasureReceipt = {
        receiptId: prep.receiptId,
        accountScopeHash: prep.accountScopeHash,
        regionCode,
        status: "PARTIAL_RETRY_PENDING",
        destroyedDek: prep.destroyedDek,
        deletedPrivateObjects: 0,
        revokedSessions: prep.revokedSessions,
        completedAt,
      };
      return this.#db.withTransaction((tx) => tx.upsertErasureReceipt(pendingReceipt));
    }
  }
}
