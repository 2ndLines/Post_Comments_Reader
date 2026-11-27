import type { SubscriptionTier } from "../../domain/contracts";
import { resolveMonthlyQuotaMsForTier } from "../../domain/metering";
import type { RuntimeParams } from "../../domain/runtime-params";
import { sha256HexSync } from "../../domain/sha256";
import type { BillingReceiptRecord, QuotaCheckOutcome, QuotaLedgerPort } from "../../ports";

interface AccountLedgerState {
  remainingQuotaMs: number;
  dailyDateKey: string;
  dailyCallsUsed: number;
  billingPeriodKey: string;
  appliedGrantKeys: string[];
}

function getUtcDateKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

function getUtcBillingMonthKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 7);
}

export class InMemoryQuotaLedger implements QuotaLedgerPort {
  private readonly accounts = new Map<string, AccountLedgerState>();
  private readonly receipts = new Map<string, BillingReceiptRecord>();
  private readonly erasedAccountHashes = new Set<string>();

  constructor(
    private readonly runtimeParams: RuntimeParams,
    private readonly nowEpochMs: () => number = () => Date.now(),
  ) {}

  private ensureAccount(userId: string, tier: SubscriptionTier): AccountLedgerState {
    const nowMs = this.nowEpochMs();
    const today = getUtcDateKey(nowMs);
    const monthKey = getUtcBillingMonthKey(nowMs);
    const existing = this.accounts.get(userId);
    if (!existing) {
      const created: AccountLedgerState = {
        remainingQuotaMs: resolveMonthlyQuotaMsForTier(tier, this.runtimeParams),
        dailyDateKey: today,
        dailyCallsUsed: 0,
        billingPeriodKey: monthKey,
        appliedGrantKeys: [`calendar:${tier}:${monthKey}`],
      };
      this.accounts.set(userId, created);
      return created;
    }
    if (existing.dailyDateKey !== today) {
      existing.dailyDateKey = today;
      existing.dailyCallsUsed = 0;
    }
    const isManagedPaidSub = existing.billingPeriodKey.startsWith("sub:") && tier !== "FREE";
    if (!isManagedPaidSub && existing.billingPeriodKey !== monthKey) {
      const grantKey = `calendar:${tier}:${monthKey}`;
      existing.billingPeriodKey = monthKey;
      if (!existing.appliedGrantKeys.includes(grantKey)) {
        existing.remainingQuotaMs = resolveMonthlyQuotaMsForTier(tier, this.runtimeParams);
        existing.appliedGrantKeys.push(grantKey);
      }
    }
    return existing;
  }

  public async precheckAndIncrementDaily(
    userId: string,
    tier: SubscriptionTier,
  ): Promise<QuotaCheckOutcome> {
    if (this.erasedAccountHashes.has(sha256HexSync(userId))) {
      return {
        allowed: false,
        remainingQuotaMs: 0,
        dailyRemainingCalls: 0,
        rejectCode: "QUOTA_EXHAUSTED",
      };
    }
    const state = this.ensureAccount(userId, tier);
    const limit = this.runtimeParams.commercial.r_daily_fup;

    if (state.dailyCallsUsed >= limit) {
      return {
        allowed: false,
        remainingQuotaMs: state.remainingQuotaMs,
        dailyRemainingCalls: 0,
        rejectCode: "DAILY_FUP_EXCEEDED",
      };
    }

    if (state.remainingQuotaMs <= 0) {
      return {
        allowed: false,
        remainingQuotaMs: 0,
        dailyRemainingCalls: Math.max(0, limit - state.dailyCallsUsed),
        rejectCode: "QUOTA_EXHAUSTED",
      };
    }

    state.dailyCallsUsed += 1;
    return {
      allowed: true,
      remainingQuotaMs: state.remainingQuotaMs,
      dailyRemainingCalls: Math.max(0, limit - state.dailyCallsUsed),
    };
  }

  public async deductSynthesizedDurationMs(
    userId: string,
    billedDurationMs: number,
  ): Promise<{ remainingQuotaMs: number }> {
    const existing = this.accounts.get(userId);
    if (!existing) {
      return { remainingQuotaMs: 0 };
    }
    const safeDeductMs = Math.max(0, Math.round(billedDurationMs));
    existing.remainingQuotaMs = Math.max(0, existing.remainingQuotaMs - safeDeductMs);
    return { remainingQuotaMs: existing.remainingQuotaMs };
  }

  public async getRemainingQuotaMs(userId: string, tier: SubscriptionTier): Promise<number> {
    if (this.erasedAccountHashes.has(sha256HexSync(userId))) {
      return 0;
    }
    return this.ensureAccount(userId, tier).remainingQuotaMs;
  }

  public isAccountErased(userId: string): boolean {
    return this.erasedAccountHashes.has(sha256HexSync(userId));
  }

  public getAccountUsageSnapshot(
    userId: string,
    tier: SubscriptionTier,
  ): {
    readonly remainingQuotaMs: number;
    readonly dailyCallsUsed: number;
    readonly dailyLimit: number;
  } {
    if (this.erasedAccountHashes.has(sha256HexSync(userId))) {
      return {
        remainingQuotaMs: 0,
        dailyCallsUsed: 0,
        dailyLimit: this.runtimeParams.commercial.r_daily_fup,
      };
    }
    const state = this.ensureAccount(userId, tier);
    return {
      remainingQuotaMs: state.remainingQuotaMs,
      dailyCallsUsed: state.dailyCallsUsed,
      dailyLimit: this.runtimeParams.commercial.r_daily_fup,
    };
  }

  public async getBillingReceipt(billingReceiptKey: string): Promise<BillingReceiptRecord | null> {
    return this.receipts.get(billingReceiptKey) ?? null;
  }

  public async saveBillingReceipt(record: BillingReceiptRecord): Promise<void> {
    this.receipts.set(record.billingReceiptKey, record);
  }

  public async eraseUserLedger(userId: string): Promise<number> {
    let erased = 0;
    if (this.accounts.delete(userId)) {
      erased += 1;
    }
    for (const [key, receipt] of this.receipts.entries()) {
      if (receipt.userId === userId) {
        this.receipts.delete(key);
        erased += 1;
      }
    }
    this.erasedAccountHashes.add(sha256HexSync(userId));
    return erased;
  }

  public async setRemainingQuotaMsForTest(
    userId: string,
    remainingQuotaMs: number,
    tier: SubscriptionTier = "FREE",
  ): Promise<void> {
    this.erasedAccountHashes.delete(sha256HexSync(userId));
    const state = this.ensureAccount(userId, tier);
    state.remainingQuotaMs = Math.max(0, Math.round(remainingQuotaMs));
  }

  public applyTierUpgrade(userId: string, newTier: SubscriptionTier): { remainingQuotaMs: number } {
    this.erasedAccountHashes.delete(sha256HexSync(userId));
    const state = this.ensureAccount(userId, newTier);
    const tierFloorMs = resolveMonthlyQuotaMsForTier(newTier, this.runtimeParams);
    if (state.remainingQuotaMs < tierFloorMs) {
      state.remainingQuotaMs = tierFloorMs;
    }
    return { remainingQuotaMs: state.remainingQuotaMs };
  }

  public async inspectAccountForTest(userId: string): Promise<{
    readonly remainingQuotaMs: number;
    readonly dailyCallsUsed: number;
    readonly receiptCount: number;
  }> {
    const state = this.accounts.get(userId);
    let receiptCount = 0;
    for (const receipt of this.receipts.values()) {
      if (receipt.userId === userId) {
        receiptCount += 1;
      }
    }
    return {
      remainingQuotaMs: state?.remainingQuotaMs ?? 0,
      dailyCallsUsed: state?.dailyCallsUsed ?? 0,
      receiptCount,
    };
  }
}
