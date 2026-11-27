import path from "node:path";
import {
  type StreamEventUnion,
  type SubscriptionTier,
  validateOutboundSseEvent,
} from "../../domain/contracts";
import { resolveMonthlyQuotaMsForTier } from "../../domain/metering";
import type { RuntimeParams } from "../../domain/runtime-params";
import { sha256HexSync } from "../../domain/sha256";
import type { BillingReceiptRecord, QuotaCheckOutcome, QuotaLedgerPort } from "../../ports";
import { readJsonFileOrNullSync, writeSecureJsonFileSync } from "./json-file-store";

const MAX_APPLIED_GRANT_KEYS = 64;

interface PersistedAccountQuotaState {
  remaining_quota_ms: number;
  daily_date_key: string;
  daily_calls_used: number;
  billing_period_key: string;
  paid_period_expires_at_ms: number | null;
  applied_grant_keys: string[];
}

interface PersistedQuotaFileShape {
  readonly version: 2;
  readonly accounts: Record<string, PersistedAccountQuotaState>;
  readonly receipts: Record<string, BillingReceiptRecord>;
  readonly erased_account_hashes?: readonly string[];
}

function getUtcDateKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

function getUtcBillingMonthKey(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 7);
}

function appendGrantKey(keys: string[], grantKey: string): void {
  if (!keys.includes(grantKey)) {
    keys.push(grantKey);
    if (keys.length > MAX_APPLIED_GRANT_KEYS) {
      keys.splice(0, keys.length - MAX_APPLIED_GRANT_KEYS);
    }
  }
}

function isRecordObject(val: unknown): val is Record<string, unknown> {
  return typeof val === "object" && val !== null && !Array.isArray(val);
}

function parseReceiptEntry(raw: unknown): BillingReceiptRecord | null {
  if (!isRecordObject(raw)) {
    return null;
  }
  const billingReceiptKey = raw.billingReceiptKey;
  const userId = raw.userId;
  const cacheDomain = raw.cacheDomain;
  const ephemeralTaskId = raw.ephemeralTaskId;
  const createdAtEpochMs = raw.createdAtEpochMs;
  if (
    typeof billingReceiptKey !== "string" ||
    typeof userId !== "string" ||
    (cacheDomain !== "PUBLIC" && cacheDomain !== "PRIVATE") ||
    typeof ephemeralTaskId !== "string" ||
    typeof createdAtEpochMs !== "number"
  ) {
    return null;
  }
  const publicCacheKeys = Array.isArray(raw.publicCacheKeys)
    ? raw.publicCacheKeys.filter((k): k is string => typeof k === "string")
    : [];
  const utteranceIds = Array.isArray(raw.utteranceIds)
    ? raw.utteranceIds.filter((id): id is string => typeof id === "string")
    : [];
  const cachedEvents: StreamEventUnion[] = [];
  if (Array.isArray(raw.cachedEvents)) {
    for (const item of raw.cachedEvents) {
      const checked = validateOutboundSseEvent(item);
      if (checked.ok) {
        cachedEvents.push(checked.value);
      }
    }
  }
  return {
    billingReceiptKey,
    userId,
    cacheDomain,
    ephemeralTaskId,
    publicCacheKeys,
    utteranceIds,
    cachedEvents,
    createdAtEpochMs,
  };
}

function parseAccountEntry(
  raw: unknown,
  todayKey: string,
  monthKey: string,
): PersistedAccountQuotaState | null {
  if (!isRecordObject(raw)) {
    return null;
  }
  const remMs = typeof raw.remaining_quota_ms === "number" ? raw.remaining_quota_ms : null;
  const dateKey = typeof raw.daily_date_key === "string" ? raw.daily_date_key : todayKey;
  const callsUsed = typeof raw.daily_calls_used === "number" ? raw.daily_calls_used : 0;
  if (remMs === null || !Number.isFinite(remMs)) {
    return null;
  }
  const legacyMonthKey = /^\d{4}-\d{2}/.test(dateKey) ? dateKey.slice(0, 7) : monthKey;
  const billingPeriodKey =
    typeof raw.billing_period_key === "string" && raw.billing_period_key.trim().length > 0
      ? raw.billing_period_key.trim()
      : legacyMonthKey;
  const paidExpiresAtMs =
    typeof raw.paid_period_expires_at_ms === "number" &&
    Number.isFinite(raw.paid_period_expires_at_ms)
      ? raw.paid_period_expires_at_ms
      : null;
  const appliedGrantKeys = Array.isArray(raw.applied_grant_keys)
    ? raw.applied_grant_keys
        .filter((k): k is string => typeof k === "string" && k.length > 0)
        .slice(-MAX_APPLIED_GRANT_KEYS)
    : [];
  return {
    remaining_quota_ms: Math.max(0, Math.round(remMs)),
    daily_date_key: dateKey,
    daily_calls_used: Math.max(0, Math.round(callsUsed)),
    billing_period_key: billingPeriodKey,
    paid_period_expires_at_ms: paidExpiresAtMs,
    applied_grant_keys: appliedGrantKeys,
  };
}

export class PersistentQuotaLedger implements QuotaLedgerPort {
  private readonly filePath: string;
  private readonly accounts = new Map<string, PersistedAccountQuotaState>();
  private readonly receipts = new Map<string, BillingReceiptRecord>();
  private readonly erasedAccountHashes = new Set<string>();

  constructor(
    dataDir: string,
    private readonly runtimeParams: RuntimeParams,
    private readonly nowEpochMs: () => number = () => Date.now(),
  ) {
    this.filePath = path.join(dataDir, "quota_ledger.json");
    this.loadFromDisk();
  }

  private loadAccountsSection(rawAccounts: unknown, todayKey: string, monthKey: string): void {
    if (!isRecordObject(rawAccounts)) {
      return;
    }
    for (const [userId, rawState] of Object.entries(rawAccounts)) {
      const entry = parseAccountEntry(rawState, todayKey, monthKey);
      if (entry) {
        this.accounts.set(userId, entry);
      }
    }
  }

  private loadReceiptsSection(rawReceipts: unknown): void {
    if (!isRecordObject(rawReceipts)) {
      return;
    }
    for (const [receiptKey, rawReceipt] of Object.entries(rawReceipts)) {
      const validReceipt = parseReceiptEntry(rawReceipt);
      if (validReceipt) {
        this.receipts.set(receiptKey, validReceipt);
      }
    }
  }

  private loadFromDisk(): void {
    const parsed = readJsonFileOrNullSync(this.filePath);
    if (!isRecordObject(parsed)) {
      this.flushToDisk();
      return;
    }
    const nowMs = this.nowEpochMs();
    const todayKey = getUtcDateKey(nowMs);
    const monthKey = getUtcBillingMonthKey(nowMs);
    this.loadAccountsSection(parsed.accounts, todayKey, monthKey);
    this.loadReceiptsSection(parsed.receipts);
    if (Array.isArray(parsed.erased_account_hashes)) {
      for (const h of parsed.erased_account_hashes) {
        if (typeof h === "string" && h.length > 0) {
          this.erasedAccountHashes.add(h);
        }
      }
    }
  }

  private flushToDisk(): void {
    const accountsObj: Record<string, PersistedAccountQuotaState> = {};
    for (const [userId, state] of this.accounts.entries()) {
      accountsObj[userId] = {
        ...state,
        applied_grant_keys: [...state.applied_grant_keys],
      };
    }
    const receiptsObj: Record<string, BillingReceiptRecord> = {};
    for (const [receiptKey, receipt] of this.receipts.entries()) {
      receiptsObj[receiptKey] = receipt;
    }
    const payload: PersistedQuotaFileShape = {
      version: 2,
      accounts: accountsObj,
      receipts: receiptsObj,
      ...(this.erasedAccountHashes.size > 0
        ? { erased_account_hashes: [...this.erasedAccountHashes] }
        : {}),
    };
    writeSecureJsonFileSync(this.filePath, payload);
  }

  private refreshBillingPeriodIfNeeded(
    state: PersistedAccountQuotaState,
    tier: SubscriptionTier,
    nowMs: number,
  ): boolean {
    if (state.billing_period_key.startsWith("sub:") && tier !== "FREE") {
      return false;
    }
    if (state.paid_period_expires_at_ms !== null) {
      if (nowMs < state.paid_period_expires_at_ms) {
        return false;
      }
      if (tier !== "FREE") {
        return false;
      }
      state.paid_period_expires_at_ms = null;
    }
    const currentMonthKey = getUtcBillingMonthKey(nowMs);
    if (state.billing_period_key === currentMonthKey) {
      return false;
    }
    const grantKey = `calendar:${tier}:${currentMonthKey}`;
    state.billing_period_key = currentMonthKey;
    if (!state.applied_grant_keys.includes(grantKey)) {
      state.remaining_quota_ms = resolveMonthlyQuotaMsForTier(tier, this.runtimeParams);
      appendGrantKey(state.applied_grant_keys, grantKey);
    }
    return true;
  }

  private ensureAccount(
    userId: string,
    tier: SubscriptionTier,
  ): { readonly state: PersistedAccountQuotaState; readonly dirty: boolean } {
    const nowMs = this.nowEpochMs();
    const todayKey = getUtcDateKey(nowMs);
    const monthKey = getUtcBillingMonthKey(nowMs);
    const existing = this.accounts.get(userId);
    if (!existing) {
      const created: PersistedAccountQuotaState = {
        remaining_quota_ms: resolveMonthlyQuotaMsForTier(tier, this.runtimeParams),
        daily_date_key: todayKey,
        daily_calls_used: 0,
        billing_period_key: monthKey,
        paid_period_expires_at_ms: null,
        applied_grant_keys: [`calendar:${tier}:${monthKey}`],
      };
      this.accounts.set(userId, created);
      return { state: created, dirty: true };
    }
    let dirty = false;
    if (existing.daily_date_key !== todayKey) {
      existing.daily_date_key = todayKey;
      existing.daily_calls_used = 0;
      dirty = true;
    }
    if (this.refreshBillingPeriodIfNeeded(existing, tier, nowMs)) {
      dirty = true;
    }
    return { state: existing, dirty };
  }

  public ensureAccountInitialized(userId: string, tier: SubscriptionTier): void {
    const { dirty } = this.ensureAccount(userId, tier);
    if (dirty) {
      this.flushToDisk();
    }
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
    const { state, dirty } = this.ensureAccount(userId, tier);
    if (dirty) {
      this.flushToDisk();
    }
    return {
      remainingQuotaMs: state.remaining_quota_ms,
      dailyCallsUsed: state.daily_calls_used,
      dailyLimit: this.runtimeParams.commercial.r_daily_fup,
    };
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
    const { state, dirty } = this.ensureAccount(userId, tier);
    const limit = this.runtimeParams.commercial.r_daily_fup;

    if (state.daily_calls_used >= limit) {
      if (dirty) {
        this.flushToDisk();
      }
      return {
        allowed: false,
        remainingQuotaMs: state.remaining_quota_ms,
        dailyRemainingCalls: 0,
        rejectCode: "DAILY_FUP_EXCEEDED",
      };
    }

    if (state.remaining_quota_ms <= 0) {
      if (dirty) {
        this.flushToDisk();
      }
      return {
        allowed: false,
        remainingQuotaMs: 0,
        dailyRemainingCalls: Math.max(0, limit - state.daily_calls_used),
        rejectCode: "QUOTA_EXHAUSTED",
      };
    }

    state.daily_calls_used += 1;
    this.flushToDisk();
    return {
      allowed: true,
      remainingQuotaMs: state.remaining_quota_ms,
      dailyRemainingCalls: Math.max(0, limit - state.daily_calls_used),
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
    existing.remaining_quota_ms = Math.max(0, existing.remaining_quota_ms - safeDeductMs);
    this.flushToDisk();
    return { remainingQuotaMs: existing.remaining_quota_ms };
  }

  public async getRemainingQuotaMs(userId: string, tier: SubscriptionTier): Promise<number> {
    if (this.erasedAccountHashes.has(sha256HexSync(userId))) {
      return 0;
    }
    const { state, dirty } = this.ensureAccount(userId, tier);
    if (dirty) {
      this.flushToDisk();
    }
    return state.remaining_quota_ms;
  }

  public async getBillingReceipt(billingReceiptKey: string): Promise<BillingReceiptRecord | null> {
    return this.receipts.get(billingReceiptKey) ?? null;
  }

  public async saveBillingReceipt(record: BillingReceiptRecord): Promise<void> {
    this.receipts.set(record.billingReceiptKey, record);
    this.flushToDisk();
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
    this.flushToDisk();
    return erased;
  }

  public setRemainingQuotaMs(
    userId: string,
    remainingQuotaMs: number,
    tier: SubscriptionTier,
  ): void {
    this.erasedAccountHashes.delete(sha256HexSync(userId));
    const { state } = this.ensureAccount(userId, tier);
    state.remaining_quota_ms = Math.max(0, Math.round(remainingQuotaMs));
    this.flushToDisk();
  }

  public grantSubscriptionPeriodQuota(params: {
    readonly userId: string;
    readonly tier: SubscriptionTier;
    readonly grantKey: string;
    readonly billingPeriodKey: string;
    readonly periodExpiresAtMs: number | null;
  }): {
    readonly remainingQuotaMs: number;
    readonly idempotentReplay: boolean;
    readonly billingPeriodKey: string;
  } {
    this.erasedAccountHashes.delete(sha256HexSync(params.userId));
    const { state } = this.ensureAccount(params.userId, params.tier);
    if (state.applied_grant_keys.includes(params.grantKey)) {
      return {
        remainingQuotaMs: state.remaining_quota_ms,
        idempotentReplay: true,
        billingPeriodKey: state.billing_period_key,
      };
    }
    const tierQuotaMs = resolveMonthlyQuotaMsForTier(params.tier, this.runtimeParams);
    const isNewPeriod = state.billing_period_key !== params.billingPeriodKey;
    state.remaining_quota_ms = isNewPeriod
      ? tierQuotaMs
      : Math.max(state.remaining_quota_ms, tierQuotaMs);
    state.billing_period_key = params.billingPeriodKey;
    state.paid_period_expires_at_ms = params.periodExpiresAtMs;
    appendGrantKey(state.applied_grant_keys, params.grantKey);
    this.flushToDisk();
    return {
      remainingQuotaMs: state.remaining_quota_ms,
      idempotentReplay: false,
      billingPeriodKey: state.billing_period_key,
    };
  }

  public applyTierUpgrade(userId: string, newTier: SubscriptionTier): { remainingQuotaMs: number } {
    this.erasedAccountHashes.delete(sha256HexSync(userId));
    const { state } = this.ensureAccount(userId, newTier);
    const tierFloorMs = resolveMonthlyQuotaMsForTier(newTier, this.runtimeParams);
    if (state.remaining_quota_ms < tierFloorMs) {
      state.remaining_quota_ms = tierFloorMs;
    }
    this.flushToDisk();
    return { remainingQuotaMs: state.remaining_quota_ms };
  }

  public resetDailyCalls(userId: string, tier: SubscriptionTier): void {
    const { state } = this.ensureAccount(userId, tier);
    state.daily_calls_used = 0;
    this.flushToDisk();
  }

  public async setRemainingQuotaMsForTest(
    userId: string,
    remainingQuotaMs: number,
    tier: SubscriptionTier = "FREE",
  ): Promise<void> {
    this.setRemainingQuotaMs(userId, remainingQuotaMs, tier);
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
      remainingQuotaMs: state?.remaining_quota_ms ?? 0,
      dailyCallsUsed: state?.daily_calls_used ?? 0,
      receiptCount,
    };
  }
}
