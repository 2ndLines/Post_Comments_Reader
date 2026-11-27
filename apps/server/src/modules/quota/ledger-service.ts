import crypto from "node:crypto";
import type { CreditRatesConfig, QuotasConfig, VendorPricingConfig } from "@pcr/config-schema";
import type { CacheDomain, CallerSource, MeteringStage, RegionCode } from "@pcr/contracts";
import type {
  DbTransactionPort,
  QuotaBalanceRecord,
  ServerDatabasePort,
  VendorUsageRecord,
} from "../../platform/db/uow.ts";
import {
  type BillingChannel,
  type CallBillingCalculation,
  type RawUsageMetrics,
  calculateCallBilling,
  estimateTtsBilledTokens,
} from "./rate-calculator.ts";

export class QuotaBalanceNotFoundError extends Error {
  readonly statusCode = 402;
  readonly errorCode = "QUOTA_EXHAUSTED" as const;

  constructor(userId: string, billingPeriodKey: string) {
    super(`Quota balance not found for period ${billingPeriodKey} (account ${userId})`);
    this.name = "QuotaBalanceNotFoundError";
  }
}

export interface QuotaServiceDeps {
  readonly db: ServerDatabasePort;
  readonly vendorPricing: VendorPricingConfig;
  readonly creditRates: CreditRatesConfig;
  readonly quotasConfig: QuotasConfig;
  readonly priceVersion: string;
  readonly rateVersion: string;
  readonly nowMs?: () => number;
}

export interface QuotaPrecheckResult {
  readonly allowed: boolean;
  readonly remainingMc: number;
  readonly grantedMc: number;
  readonly usedMc: number;
  readonly adjustmentMc: number;
}

export interface SettleCallInput {
  readonly idempotencyKey: string;
  readonly ephemeralTaskId: string;
  readonly userId?: string | null;
  readonly billingPeriodKey?: string | null;
  readonly callerSource: CallerSource;
  readonly regionCode: RegionCode;
  readonly stage: MeteringStage;
  readonly seq: number;
  readonly channel: BillingChannel;
  readonly cacheDomain?: CacheDomain;
  readonly isSameAccountReplay?: boolean;
  readonly isOfficialSample?: boolean;
  readonly providerId: string;
  readonly modelId: string;
  readonly failoverFrom?: string | null;
  readonly failoverFromModelId?: string | null;
  readonly metrics: RawUsageMetrics;
  readonly reason?: string;
}

export interface SettleCallOutput {
  readonly duplicated: boolean;
  readonly usageId: string;
  readonly entryId: string | null;
  readonly remainingMc: number;
  readonly quotaExhausted: boolean;
  readonly costMicros: number;
  readonly savedCostMicros: number;
  readonly deltaMc: number;
}

export interface RefundQuotaInput {
  readonly refundIdempotencyKey: string;
  readonly userId: string;
  readonly billingPeriodKey: string;
  readonly originalUsageId?: string | null;
  readonly refundMc: number;
  readonly reason: string;
}

export interface RefundQuotaOutput {
  readonly duplicated: boolean;
  readonly entryId: string;
  readonly refundedMc: number;
  readonly remainingMc: number;
  readonly quotaExhausted: boolean;
}

export function computeRemainingMc(balance: QuotaBalanceRecord): number {
  return balance.grantedMc + balance.adjustmentMc - balance.usedMc;
}

function readIntMetric(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.round(value);
}

function isExemptFreeSettlement(input: SettleCallInput): boolean {
  if (input.isOfficialSample === true || input.stage === "replay_free") {
    return true;
  }
  return input.isSameAccountReplay === true && input.stage === "cache_hit";
}

function isUniqueConstraintError(err: unknown): boolean {
  if (typeof err !== "object" || err === null) {
    return false;
  }
  const record = err as Record<string, unknown>;
  if (record.code === "23505") {
    return true;
  }
  return err instanceof Error && err.message.includes("UNIQUE_CONSTRAINT_VIOLATION");
}

function buildVendorUsageRecord(
  input: SettleCallInput,
  usageId: string,
  priceVersion: string,
  billing: CallBillingCalculation,
  createdAt: Date,
): VendorUsageRecord {
  const effectiveBilledTokens =
    billing.billingMode === "PER_1M_TOKENS" && input.channel === "tts"
      ? estimateTtsBilledTokens(input.metrics)
      : readIntMetric(input.metrics.billedTokens);
  return {
    usageId,
    idempotencyKey: input.idempotencyKey,
    ephemeralTaskId: input.ephemeralTaskId,
    callerSource: input.callerSource,
    regionCode: input.regionCode,
    stage: input.stage,
    seq: Math.max(0, Math.round(input.seq)),
    channel: input.channel,
    providerId: input.providerId,
    modelId: input.modelId,
    priceVersion,
    failoverFrom: input.failoverFrom ?? null,
    inputTokens: readIntMetric(input.metrics.inputTokens),
    outputTokens: readIntMetric(input.metrics.outputTokens),
    cachedInputTokens: readIntMetric(input.metrics.cachedInputTokens),
    billedChars: readIntMetric(input.metrics.billedChars),
    billedTokens: effectiveBilledTokens,
    audioDurationMs: readIntMetric(input.metrics.audioDurationMs),
    costMicros: billing.costMicros,
    currency: billing.currency,
    savedCostMicros: billing.savedCostMicros,
    createdAt,
  };
}

async function buildDuplicateOutput(
  tx: DbTransactionPort,
  existingUsage: VendorUsageRecord,
  input: SettleCallInput,
  lockedBalance: QuotaBalanceRecord | null,
): Promise<SettleCallOutput> {
  const existingLedger = await tx.findQuotaLedgerByIdempotencyKey(input.idempotencyKey);
  const deltaMc = existingLedger !== null ? Math.max(0, -existingLedger.deltaMc) : 0;
  const exemptFree = deltaMc === 0 && isExemptFreeSettlement(input);
  const remainingMc = lockedBalance !== null ? computeRemainingMc(lockedBalance) : 0;
  const quotaExhausted = lockedBalance !== null && !exemptFree ? remainingMc <= 0 : false;
  return {
    duplicated: true,
    usageId: existingUsage.usageId,
    entryId: existingLedger?.entryId ?? null,
    remainingMc,
    quotaExhausted,
    costMicros: existingUsage.costMicros,
    savedCostMicros: existingUsage.savedCostMicros,
    deltaMc,
  };
}

export class QuotaService {
  readonly #db: ServerDatabasePort;
  readonly #vendorPricing: VendorPricingConfig;
  readonly #creditRates: CreditRatesConfig;
  readonly #quotasConfig: QuotasConfig;
  readonly #priceVersion: string;
  readonly #rateVersion: string;
  readonly #nowMs: () => number;

  constructor(deps: QuotaServiceDeps) {
    this.#db = deps.db;
    this.#vendorPricing = deps.vendorPricing;
    this.#creditRates = deps.creditRates;
    this.#quotasConfig = deps.quotasConfig;
    this.#priceVersion = deps.priceVersion;
    this.#rateVersion = deps.rateVersion;
    this.#nowMs = deps.nowMs ?? (() => Date.now());
  }

  async precheck(userId: string, billingPeriodKey: string): Promise<QuotaPrecheckResult> {
    const balance = await this.#db.withTransaction((tx) =>
      tx.lockQuotaBalance(userId, billingPeriodKey),
    );
    if (balance === null) {
      return {
        allowed: false,
        remainingMc: 0,
        grantedMc: 0,
        usedMc: 0,
        adjustmentMc: 0,
      };
    }
    const remainingMc = computeRemainingMc(balance);
    return {
      allowed: remainingMc > 0,
      remainingMc,
      grantedMc: balance.grantedMc,
      usedMc: balance.usedMc,
      adjustmentMc: balance.adjustmentMc,
    };
  }

  async settleCall(input: SettleCallInput): Promise<SettleCallOutput> {
    const billing = calculateCallBilling({
      callerSource: input.callerSource,
      stage: input.stage,
      channel: input.channel,
      ...(input.cacheDomain !== undefined ? { cacheDomain: input.cacheDomain } : {}),
      ...(input.isSameAccountReplay !== undefined
        ? { isSameAccountReplay: input.isSameAccountReplay }
        : {}),
      ...(input.isOfficialSample !== undefined ? { isOfficialSample: input.isOfficialSample } : {}),
      chargeSharedCacheHit: this.#quotasConfig.charge_shared_cache_hit,
      providerId: input.providerId,
      modelId: input.modelId,
      failoverFrom: input.failoverFrom ?? null,
      failoverFromModelId: input.failoverFromModelId ?? null,
      metrics: input.metrics,
      vendorPricing: this.#vendorPricing,
      creditRates: this.#creditRates,
    });

    try {
      return await this.#db.withTransaction((tx) => this.#settleInTx(tx, input, billing));
    } catch (err) {
      if (!isUniqueConstraintError(err)) {
        throw err;
      }
      return this.#readExistingAfterConflict(input);
    }
  }

  async #readExistingAfterConflict(input: SettleCallInput): Promise<SettleCallOutput> {
    return this.#db.withTransaction(async (tx) => {
      const lockedBalance =
        input.userId && input.billingPeriodKey
          ? await tx.lockQuotaBalance(input.userId, input.billingPeriodKey)
          : null;
      const existingUsage = await tx.findVendorUsageByIdempotencyKey(input.idempotencyKey);
      if (existingUsage === null) {
        throw new Error(`IDEMPOTENCY_CONFLICT_UNRESOLVED:${input.idempotencyKey}`);
      }
      return buildDuplicateOutput(tx, existingUsage, input, lockedBalance);
    });
  }

  async #settleInTx(
    tx: DbTransactionPort,
    input: SettleCallInput,
    billing: CallBillingCalculation,
  ): Promise<SettleCallOutput> {
    if (!billing.debitUserPool) {
      return this.#settleNonUserInTx(tx, input, billing);
    }
    return this.#settleUserBilledInTx(tx, input, billing);
  }

  async #settleNonUserInTx(
    tx: DbTransactionPort,
    input: SettleCallInput,
    billing: CallBillingCalculation,
  ): Promise<SettleCallOutput> {
    const existingUsage = await tx.findVendorUsageByIdempotencyKey(input.idempotencyKey);
    if (existingUsage !== null) {
      return buildDuplicateOutput(tx, existingUsage, input, null);
    }
    const nowDate = new Date(this.#nowMs());
    const usageId = `usage_${crypto.randomUUID()}`;
    await tx.insertVendorUsage(
      buildVendorUsageRecord(input, usageId, this.#priceVersion, billing, nowDate),
    );
    return {
      duplicated: false,
      usageId,
      entryId: null,
      remainingMc: 0,
      quotaExhausted: false,
      costMicros: billing.costMicros,
      savedCostMicros: billing.savedCostMicros,
      deltaMc: 0,
    };
  }

  async #settleUserBilledInTx(
    tx: DbTransactionPort,
    input: SettleCallInput,
    billing: CallBillingCalculation,
  ): Promise<SettleCallOutput> {
    const exemptFree = billing.deltaMc === 0 && isExemptFreeSettlement(input);
    const userId = input.userId ?? null;
    const billingPeriodKey = input.billingPeriodKey ?? null;

    // Lock-before-check: serialize concurrent transactions on the account's quota row FIRST.
    const lockedBalance =
      userId !== null && billingPeriodKey !== null
        ? await tx.lockQuotaBalance(userId, billingPeriodKey)
        : null;
    if (lockedBalance === null && !exemptFree) {
      throw new QuotaBalanceNotFoundError(userId ?? "<missing>", billingPeriodKey ?? "<missing>");
    }

    const existingUsage = await tx.findVendorUsageByIdempotencyKey(input.idempotencyKey);
    if (existingUsage !== null) {
      return buildDuplicateOutput(tx, existingUsage, input, lockedBalance);
    }

    const nowDate = new Date(this.#nowMs());
    const usageId = `usage_${crypto.randomUUID()}`;
    await tx.insertVendorUsage(
      buildVendorUsageRecord(input, usageId, this.#priceVersion, billing, nowDate),
    );

    if (lockedBalance === null) {
      return {
        duplicated: false,
        usageId,
        entryId: null,
        remainingMc: 0,
        quotaExhausted: false,
        costMicros: billing.costMicros,
        savedCostMicros: billing.savedCostMicros,
        deltaMc: 0,
      };
    }

    const { entryId, nextUsedMc } = await this.#recordLedgerDebitIfNeeded(
      tx,
      input,
      usageId,
      lockedBalance,
      billing.deltaMc,
      nowDate,
    );
    const remainingMc = lockedBalance.grantedMc + lockedBalance.adjustmentMc - nextUsedMc;
    return {
      duplicated: false,
      usageId,
      entryId,
      remainingMc,
      quotaExhausted: exemptFree ? false : remainingMc <= 0,
      costMicros: billing.costMicros,
      savedCostMicros: billing.savedCostMicros,
      deltaMc: billing.deltaMc,
    };
  }

  async #recordLedgerDebitIfNeeded(
    tx: DbTransactionPort,
    input: SettleCallInput,
    usageId: string,
    lockedBalance: QuotaBalanceRecord,
    deltaMc: number,
    nowDate: Date,
  ): Promise<{ readonly entryId: string | null; readonly nextUsedMc: number }> {
    if (deltaMc <= 0) {
      return { entryId: null, nextUsedMc: lockedBalance.usedMc };
    }
    const entryId = `ledger_${crypto.randomUUID()}`;
    const nextUsedMc = lockedBalance.usedMc + deltaMc;
    await tx.insertQuotaLedgerEntry({
      entryId,
      userId: lockedBalance.userId,
      billingPeriodKey: lockedBalance.billingPeriodKey,
      usageId,
      idempotencyKey: input.idempotencyKey,
      stage: input.stage,
      deltaMc: -deltaMc,
      reason: input.reason ?? `${input.stage}:${input.channel}`,
      rateVersion: this.#rateVersion,
      createdAt: nowDate,
    });
    await tx.updateQuotaBalanceUsage(
      lockedBalance.userId,
      lockedBalance.billingPeriodKey,
      nextUsedMc,
      lockedBalance.adjustmentMc,
      nowDate,
    );
    return { entryId, nextUsedMc };
  }

  async refund(input: RefundQuotaInput): Promise<RefundQuotaOutput> {
    const refundMc = Math.round(input.refundMc);
    if (!Number.isFinite(refundMc) || refundMc <= 0) {
      throw new RangeError("INVALID_REFUND_MC: refundMc must be a positive integer");
    }

    return this.#db.withTransaction(async (tx) => {
      // Lock-before-check: lock quota balance BEFORE checking refund idempotency.
      const lockedBalance = await tx.lockQuotaBalance(input.userId, input.billingPeriodKey);
      if (lockedBalance === null) {
        throw new QuotaBalanceNotFoundError(input.userId, input.billingPeriodKey);
      }
      const existing = await tx.findQuotaLedgerByIdempotencyKey(input.refundIdempotencyKey);
      if (existing !== null) {
        const remainingMc = computeRemainingMc(lockedBalance);
        return {
          duplicated: true,
          entryId: existing.entryId,
          refundedMc: existing.deltaMc,
          remainingMc,
          quotaExhausted: remainingMc <= 0,
        };
      }

      const nowDate = new Date(this.#nowMs());
      const entryId = `ledger_${crypto.randomUUID()}`;
      await tx.insertQuotaLedgerEntry({
        entryId,
        userId: input.userId,
        billingPeriodKey: input.billingPeriodKey,
        usageId: input.originalUsageId ?? null,
        idempotencyKey: input.refundIdempotencyKey,
        stage: "refund",
        deltaMc: refundMc,
        reason: input.reason,
        rateVersion: this.#rateVersion,
        createdAt: nowDate,
      });

      const nextAdjustmentMc = lockedBalance.adjustmentMc + refundMc;
      await tx.updateQuotaBalanceUsage(
        input.userId,
        input.billingPeriodKey,
        lockedBalance.usedMc,
        nextAdjustmentMc,
        nowDate,
      );

      const remainingMc = lockedBalance.grantedMc + nextAdjustmentMc - lockedBalance.usedMc;
      return {
        duplicated: false,
        entryId,
        refundedMc: refundMc,
        remainingMc,
        quotaExhausted: remainingMc <= 0,
      };
    });
  }
}
