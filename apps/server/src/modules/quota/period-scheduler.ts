import type { QuotasConfig } from "@pcr/config-schema";
import type { TierCode } from "@pcr/contracts";
import type { QuotaBalanceRecord, ServerDatabasePort } from "../../platform/db/uow.ts";

export interface ActiveSubscriptionWindow {
  readonly billingPeriodKey: string;
  readonly tier: TierCode;
  readonly expiresAtEpochMs: number;
}

export interface EnsureBillingPeriodInput {
  readonly userId: string;
  readonly tier: TierCode;
  readonly rateVersion: string;
  readonly quotasConfig: QuotasConfig;
  readonly nowEpochMs: number;
  readonly activeSubscription?: ActiveSubscriptionWindow | null;
}

export interface RolloverSubscriptionPeriodInput {
  readonly userId: string;
  readonly tier: TierCode;
  readonly billingPeriodKey: string;
  readonly rateVersion: string;
  readonly quotasConfig: QuotasConfig;
  readonly nowEpochMs: number;
}

export interface PeriodRolloverResult {
  readonly balance: QuotaBalanceRecord;
  readonly rolledOver: boolean;
}

export function getUtcCalendarMonthKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 7);
}

export function isSubscriptionPeriodKey(billingPeriodKey: string): boolean {
  return billingPeriodKey.startsWith("sub:");
}

export function resolveTierGrantedMc(tier: TierCode, quotasConfig: QuotasConfig): number {
  return quotasConfig.tiers[tier].period_pool_mc;
}

function isSubscriptionWindowActive(
  sub: ActiveSubscriptionWindow | null | undefined,
  nowEpochMs: number,
): sub is ActiveSubscriptionWindow {
  if (sub === null || sub === undefined) {
    return false;
  }
  return (
    isSubscriptionPeriodKey(sub.billingPeriodKey) &&
    sub.tier !== "FREE" &&
    nowEpochMs < sub.expiresAtEpochMs
  );
}

export async function ensureCurrentBillingPeriod(
  db: ServerDatabasePort,
  input: EnsureBillingPeriodInput,
): Promise<PeriodRolloverResult> {
  const activeSub = isSubscriptionWindowActive(input.activeSubscription, input.nowEpochMs)
    ? input.activeSubscription
    : null;
  const targetPeriodKey =
    activeSub !== null ? activeSub.billingPeriodKey : getUtcCalendarMonthKey(input.nowEpochMs);
  const effectiveTier = activeSub !== null ? activeSub.tier : input.tier;

  return db.withTransaction(async (tx) => {
    const existing = await tx.lockQuotaBalance(input.userId, targetPeriodKey);
    if (existing !== null) {
      return { balance: existing, rolledOver: false };
    }

    const freshRecord: QuotaBalanceRecord = {
      userId: input.userId,
      billingPeriodKey: targetPeriodKey,
      tier: effectiveTier,
      rateVersion: input.rateVersion,
      grantedMc: resolveTierGrantedMc(effectiveTier, input.quotasConfig),
      usedMc: 0,
      adjustmentMc: 0,
      updatedAt: new Date(input.nowEpochMs),
    };
    const created = await tx.upsertQuotaBalance(freshRecord);
    return { balance: created, rolledOver: true };
  });
}

export async function rolloverSubscriptionPeriod(
  db: ServerDatabasePort,
  input: RolloverSubscriptionPeriodInput,
): Promise<PeriodRolloverResult> {
  if (!isSubscriptionPeriodKey(input.billingPeriodKey)) {
    throw new Error(
      `INVALID_SUBSCRIPTION_PERIOD_KEY: expected "sub:*" prefix, got "${input.billingPeriodKey}"`,
    );
  }
  if (input.tier === "FREE") {
    throw new Error("INVALID_SUBSCRIPTION_TIER: paid subscription rollover requires PLUS or PRO");
  }

  return db.withTransaction(async (tx) => {
    const existing = await tx.lockQuotaBalance(input.userId, input.billingPeriodKey);
    if (existing !== null) {
      return { balance: existing, rolledOver: false };
    }

    const freshRecord: QuotaBalanceRecord = {
      userId: input.userId,
      billingPeriodKey: input.billingPeriodKey,
      tier: input.tier,
      rateVersion: input.rateVersion,
      grantedMc: resolveTierGrantedMc(input.tier, input.quotasConfig),
      usedMc: 0,
      adjustmentMc: 0,
      updatedAt: new Date(input.nowEpochMs),
    };
    const created = await tx.upsertQuotaBalance(freshRecord);
    return { balance: created, rolledOver: true };
  });
}
