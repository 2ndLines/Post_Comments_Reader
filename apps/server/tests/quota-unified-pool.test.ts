import type { CallerSource, RegionCode } from "@pcr/contracts";
import { describe, expect, it } from "vitest";
import {
  QuotaService,
  calculateCallBilling,
  calculateVendorCostMicros,
  ensureCurrentBillingPeriod,
  getUtcCalendarMonthKey,
  rolloverSubscriptionPeriod,
} from "../src/modules/quota/index.ts";
import { loadRegionConfigSet } from "../src/platform/config/config-loader.ts";
import { InMemoryServerDatabase } from "../src/platform/db/in-memory-db.ts";

async function seedUserAndPeriod(
  db: InMemoryServerDatabase,
  params: {
    readonly userId: string;
    readonly regionCode: RegionCode;
    readonly billingPeriodKey: string;
    readonly tier: "FREE" | "PLUS" | "PRO";
    readonly grantedMc: number;
    readonly usedMc?: number;
    readonly nowEpochMs?: number;
  },
): Promise<void> {
  const nowDate = new Date(params.nowEpochMs ?? 1_764_100_000_000);
  await db.withTransaction(async (tx) => {
    await tx.createUser({
      userId: params.userId,
      homeRegion: params.regionCode,
      status: "ACTIVE",
      supportCode: `SUP-${params.userId}`,
      emailHash: null,
      emailEnc: null,
      createdAt: nowDate,
      erasedAt: null,
    });
    await tx.upsertQuotaBalance({
      userId: params.userId,
      billingPeriodKey: params.billingPeriodKey,
      tier: params.tier,
      rateVersion: "rates-v1",
      grantedMc: params.grantedMc,
      usedMc: params.usedMc ?? 0,
      adjustmentMc: 0,
      updatedAt: nowDate,
    });
  });
}

describe("Unified millicredit pool dual-layer billing calculator", () => {
  it("computes exact LLM and TTS vendor costMicros and Math.ceil user deltaMc across billing modes", () => {
    const cnConfig = loadRegionConfigSet("CN-Region");
    const intlConfig = loadRegionConfigSet("Global-Region");

    // DeepSeek CN: input=2_000_000/1M, cached=500_000/1M, output=8_000_000/1M CNY micros
    // 10_000 total input (4_000 cached + 6_000 uncached) + 2_000 output:
    // costMicros = (6000*2_000_000 + 4000*500_000 + 2000*8_000_000) / 1_000_000 = 12000 + 2000 + 16000 = 30000
    const llmCost = calculateVendorCostMicros({
      channel: "llm",
      providerId: "deepseek",
      modelId: "deepseek-chat",
      metrics: { inputTokens: 10_000, cachedInputTokens: 4_000, outputTokens: 2_000 },
      vendorPricing: cnConfig.vendorPricing,
    });
    expect(llmCost.costMicros).toBe(30_000);
    expect(llmCost.currency).toBe("CNY");

    // TTS PER_10K_CHARS (dashscope cosyvoice-v2: 2_000_000 micros / 10k chars, 8_000 mc / 10k chars)
    // 1 char -> ceil(1 * 8000 / 10000) = 1 mc, ceil(1 * 2_000_000 / 10000) = 200 micros
    const ttsCharBilling = calculateCallBilling({
      callerSource: "client_stream_tts",
      stage: "tts",
      channel: "tts",
      providerId: "dashscope",
      modelId: "cosyvoice-v2",
      metrics: { billedChars: 1 },
      vendorPricing: cnConfig.vendorPricing,
      creditRates: cnConfig.creditRates,
      chargeSharedCacheHit: true,
    });
    expect(ttsCharBilling.costMicros).toBe(200);
    expect(ttsCharBilling.deltaMc).toBe(1);
    expect(ttsCharBilling.savedCostMicros).toBe(0);

    // TTS PER_1M_TOKENS (openai gpt-4o-mini-tts: 12_000_000 micros / 1M, 12_000 mc / 1M)
    const ttsTokenBilling = calculateCallBilling({
      callerSource: "client_stream_tts",
      stage: "tts",
      channel: "tts",
      providerId: "openai",
      modelId: "gpt-4o-mini-tts",
      metrics: { billedTokens: 25_000 },
      vendorPricing: intlConfig.vendorPricing,
      creditRates: intlConfig.creditRates,
      chargeSharedCacheHit: true,
    });
    expect(ttsTokenBilling.costMicros).toBe(300_000);
    expect(ttsTokenBilling.deltaMc).toBe(300);

    // TTS PER_MINUTE_AUDIO (google-tts chirp3-hd: 16_000 micros / min, 2_000 mc / min)
    // 30_000 ms (0.5 min) -> 8_000 micros, 1_000 mc
    const ttsDurationBilling = calculateCallBilling({
      callerSource: "client_stream_tts",
      stage: "tts",
      channel: "tts",
      providerId: "google-tts",
      modelId: "chirp3-hd",
      metrics: { audioDurationMs: 30_000 },
      vendorPricing: intlConfig.vendorPricing,
      creditRates: intlConfig.creditRates,
      chargeSharedCacheHit: true,
    });
    expect(ttsDurationBilling.costMicros).toBe(8_000);
    expect(ttsDurationBilling.deltaMc).toBe(1_000);
  });

  it("enforces failover no-surcharge: user deltaMc = min(actualMc, primaryEquivalentMc) while vendor_usage keeps real backup cost", () => {
    const cnConfig = loadRegionConfigSet("CN-Region");
    // Backup volcengine is more expensive (12_000 mc/10k chars, 3_500_000 micros/10k chars)
    // Primary dashscope is cheaper (8_000 mc/10k chars, 2_000_000 micros/10k chars)
    const failoverBilling = calculateCallBilling({
      callerSource: "client_stream_tts",
      stage: "tts",
      channel: "tts",
      providerId: "volcengine",
      modelId: "seed-tts-1.0",
      failoverFrom: "dashscope",
      failoverFromModelId: "cosyvoice-v2",
      metrics: { billedChars: 5_000 },
      vendorPricing: cnConfig.vendorPricing,
      creditRates: cnConfig.creditRates,
      chargeSharedCacheHit: true,
    });

    // Real vendor cost uses actual backup provider (volcengine: 0.5 * 3_500_000 = 1_750_000)
    expect(failoverBilling.costMicros).toBe(1_750_000);
    // User debit is capped at primary equivalent (dashscope: 0.5 * 8_000 = 4_000, NOT 6_000)
    expect(failoverBilling.deltaMc).toBe(4_000);

    // Reverse failover (backup cheaper than primary): user gets the lower actualMc
    const cheaperBackupBilling = calculateCallBilling({
      callerSource: "client_stream_tts",
      stage: "tts",
      channel: "tts",
      providerId: "dashscope",
      modelId: "cosyvoice-v2",
      failoverFrom: "volcengine",
      failoverFromModelId: "seed-tts-1.0",
      metrics: { billedChars: 5_000 },
      vendorPricing: cnConfig.vendorPricing,
      creditRates: cnConfig.creditRates,
      chargeSharedCacheHit: true,
    });
    expect(cheaperBackupBilling.deltaMc).toBe(4_000);
  });

  it("applies cross-account PUBLIC cache hit dual-layer separation and chargeSharedCacheHit toggle", () => {
    const cnConfig = loadRegionConfigSet("CN-Region");

    // Cross-account PUBLIC text/translation cache hit -> text debit MUST be 0, vendor cost 0, saved > 0
    const publicTextHit = calculateCallBilling({
      callerSource: "client_stream_plan",
      stage: "cache_hit",
      channel: "llm",
      cacheDomain: "PUBLIC",
      isSameAccountReplay: false,
      isOfficialSample: false,
      providerId: "deepseek",
      modelId: "deepseek-chat",
      metrics: { inputTokens: 10_000, outputTokens: 2_000, cachedInputTokens: 0 },
      vendorPricing: cnConfig.vendorPricing,
      creditRates: cnConfig.creditRates,
      chargeSharedCacheHit: true,
    });
    expect(publicTextHit.costMicros).toBe(0);
    expect(publicTextHit.savedCostMicros).toBeGreaterThan(0);
    expect(publicTextHit.deltaMc).toBe(0);

    // Cross-account PUBLIC audio cache hit with chargeSharedCacheHit=true -> speech debited, vendor cost 0
    const publicAudioHitCharged = calculateCallBilling({
      callerSource: "client_stream_tts",
      stage: "cache_hit",
      channel: "tts",
      cacheDomain: "PUBLIC",
      isSameAccountReplay: false,
      isOfficialSample: false,
      providerId: "dashscope",
      modelId: "cosyvoice-v2",
      metrics: { billedChars: 2_500 },
      vendorPricing: cnConfig.vendorPricing,
      creditRates: cnConfig.creditRates,
      chargeSharedCacheHit: true,
    });
    expect(publicAudioHitCharged.costMicros).toBe(0);
    expect(publicAudioHitCharged.savedCostMicros).toBe(500_000);
    expect(publicAudioHitCharged.deltaMc).toBe(2_000);

    // Same cross-account PUBLIC audio cache hit with chargeSharedCacheHit=false -> user debit 0
    const publicAudioHitFree = calculateCallBilling({
      callerSource: "client_stream_tts",
      stage: "cache_hit",
      channel: "tts",
      cacheDomain: "PUBLIC",
      isSameAccountReplay: false,
      isOfficialSample: false,
      providerId: "dashscope",
      modelId: "cosyvoice-v2",
      metrics: { billedChars: 2_500 },
      vendorPricing: cnConfig.vendorPricing,
      creditRates: cnConfig.creditRates,
      chargeSharedCacheHit: false,
    });
    expect(publicAudioHitFree.costMicros).toBe(0);
    expect(publicAudioHitFree.savedCostMicros).toBe(500_000);
    expect(publicAudioHitFree.deltaMc).toBe(0);

    // Same-account replay OR official sample -> ALWAYS 0 debit
    const sameAccountReplay = calculateCallBilling({
      callerSource: "client_stream_tts",
      stage: "cache_hit",
      channel: "tts",
      cacheDomain: "PUBLIC",
      isSameAccountReplay: true,
      providerId: "dashscope",
      modelId: "cosyvoice-v2",
      metrics: { billedChars: 2_500 },
      vendorPricing: cnConfig.vendorPricing,
      creditRates: cnConfig.creditRates,
      chargeSharedCacheHit: true,
    });
    expect(sameAccountReplay.costMicros).toBe(0);
    expect(sameAccountReplay.deltaMc).toBe(0);

    const officialSample = calculateCallBilling({
      callerSource: "client_stream_tts",
      stage: "cache_hit",
      channel: "tts",
      cacheDomain: "PUBLIC",
      isOfficialSample: true,
      providerId: "dashscope",
      modelId: "cosyvoice-v2",
      metrics: { billedChars: 2_500 },
      vendorPricing: cnConfig.vendorPricing,
      creditRates: cnConfig.creditRates,
      chargeSharedCacheHit: true,
    });
    expect(officialSample.costMicros).toBe(0);
    expect(officialSample.deltaMc).toBe(0);

    // Expired same-account replay triggering fresh TTS MUST charge normally!
    const expiredSameAccountFreshTts = calculateCallBilling({
      callerSource: "client_stream_tts",
      stage: "tts",
      channel: "tts",
      cacheDomain: "PUBLIC",
      isSameAccountReplay: true,
      providerId: "dashscope",
      modelId: "cosyvoice-v2",
      metrics: { billedChars: 2_500 },
      vendorPricing: cnConfig.vendorPricing,
      creditRates: cnConfig.creditRates,
      chargeSharedCacheHit: true,
    });
    expect(expiredSameAccountFreshTts.costMicros).toBe(500_000);
    expect(expiredSameAccountFreshTts.deltaMc).toBe(2_000);
  });

  it("estimates speech tokens deterministically on Global-Region PER_1M_TOKENS PUBLIC cache hit when billedTokens is absent", () => {
    const intlConfig = loadRegionConfigSet("Global-Region");

    const globalChargedHit = calculateCallBilling({
      callerSource: "client_stream_tts",
      stage: "cache_hit",
      channel: "tts",
      cacheDomain: "PUBLIC",
      isSameAccountReplay: false,
      isOfficialSample: false,
      providerId: "openai",
      modelId: "gpt-4o-mini-tts",
      metrics: { billedChars: 120, audioDurationMs: 12_000 },
      vendorPricing: intlConfig.vendorPricing,
      creditRates: intlConfig.creditRates,
      chargeSharedCacheHit: true,
    });
    expect(globalChargedHit.costMicros).toBe(0);
    expect(globalChargedHit.savedCostMicros).toBeGreaterThan(0);
    expect(globalChargedHit.deltaMc).toBeGreaterThan(0);

    const globalFreeHit = calculateCallBilling({
      callerSource: "client_stream_tts",
      stage: "cache_hit",
      channel: "tts",
      cacheDomain: "PUBLIC",
      isSameAccountReplay: false,
      isOfficialSample: false,
      providerId: "openai",
      modelId: "gpt-4o-mini-tts",
      metrics: { billedChars: 120, audioDurationMs: 12_000 },
      vendorPricing: intlConfig.vendorPricing,
      creditRates: intlConfig.creditRates,
      chargeSharedCacheHit: false,
    });
    expect(globalFreeHit.costMicros).toBe(0);
    expect(globalFreeHit.savedCostMicros).toBeGreaterThan(0);
    expect(globalFreeHit.deltaMc).toBe(0);
  });
});

describe("QuotaService atomic transaction, idempotency, soft-landing, non-terminal isolation & refunds", () => {
  it("settles call atomically, enforces idempotency, allows single in-flight negative soft-landing, and supports idempotent refund without mutating vendor_usage", async () => {
    const db = new InMemoryServerDatabase();
    const cnConfig = loadRegionConfigSet("CN-Region");
    const quotaService = new QuotaService({
      db,
      vendorPricing: cnConfig.vendorPricing,
      creditRates: cnConfig.creditRates,
      quotasConfig: cnConfig.quotas,
      priceVersion: "price-2026-11",
      rateVersion: "rate-2026-11",
    });

    await seedUserAndPeriod(db, {
      userId: "user_soft_1",
      regionCode: "CN-Region",
      billingPeriodKey: "2026-11",
      tier: "FREE",
      grantedMc: 1_500,
    });

    const preOk = await quotaService.precheck("user_soft_1", "2026-11");
    expect(preOk.allowed).toBe(true);
    expect(preOk.remainingMc).toBe(1_500);

    // Single in-flight call costs 2_000 mc (2500 chars * 8000 / 10000) -> crosses into -500 soft-landing!
    const first = await quotaService.settleCall({
      idempotencyKey: "task_1:tts:1",
      ephemeralTaskId: "task_1_ephemeral",
      userId: "user_soft_1",
      billingPeriodKey: "2026-11",
      callerSource: "client_stream_tts",
      regionCode: "CN-Region",
      stage: "tts",
      seq: 1,
      channel: "tts",
      providerId: "dashscope",
      modelId: "cosyvoice-v2",
      metrics: { billedChars: 2_500 },
    });
    expect(first.duplicated).toBe(false);
    expect(first.deltaMc).toBe(2_000);
    expect(first.costMicros).toBe(500_000);
    expect(first.savedCostMicros).toBe(0);
    expect(first.remainingMc).toBe(-500);
    expect(first.quotaExhausted).toBe(true);

    // Duplicate retry with identical idempotencyKey MUST NOT double-debit or duplicate vendor_usage
    const duplicate = await quotaService.settleCall({
      idempotencyKey: "task_1:tts:1",
      ephemeralTaskId: "task_1_ephemeral",
      userId: "user_soft_1",
      billingPeriodKey: "2026-11",
      callerSource: "client_stream_tts",
      regionCode: "CN-Region",
      stage: "tts",
      seq: 1,
      channel: "tts",
      providerId: "dashscope",
      modelId: "cosyvoice-v2",
      metrics: { billedChars: 2_500 },
    });
    expect(duplicate.duplicated).toBe(true);
    expect(duplicate.remainingMc).toBe(-500);
    expect(duplicate.deltaMc).toBe(2_000);

    const preExhausted = await quotaService.precheck("user_soft_1", "2026-11");
    expect(preExhausted.allowed).toBe(false);
    expect(preExhausted.remainingMc).toBe(-500);

    // Idempotent refund restores balance without mutating historical vendor_usage
    const refund1 = await quotaService.refund({
      refundIdempotencyKey: "refund:task_1:tts:1",
      userId: "user_soft_1",
      billingPeriodKey: "2026-11",
      originalUsageId: first.usageId,
      refundMc: 800,
      reason: "incident_compensation",
    });
    expect(refund1.duplicated).toBe(false);
    expect(refund1.remainingMc).toBe(300);
    expect(refund1.quotaExhausted).toBe(false);

    const refundDup = await quotaService.refund({
      refundIdempotencyKey: "refund:task_1:tts:1",
      userId: "user_soft_1",
      billingPeriodKey: "2026-11",
      originalUsageId: first.usageId,
      refundMc: 800,
      reason: "incident_compensation",
    });
    expect(refundDup.duplicated).toBe(true);
    expect(refundDup.remainingMc).toBe(300);

    const audit = await db.withTransaction(async (tx) => {
      const usageRows = await tx.listVendorUsageByTask("task_1_ephemeral");
      const ledgerRows = await tx.listQuotaLedgerEntries("user_soft_1", "2026-11");
      return { usageRows, ledgerRows };
    });
    expect(audit.usageRows).toHaveLength(1);
    expect(audit.usageRows[0]?.costMicros).toBe(500_000);
    expect(audit.ledgerRows).toHaveLength(2);
    expect(audit.ledgerRows[0]?.deltaMc).toBe(-2_000);
    expect(audit.ledgerRows[1]?.deltaMc).toBe(800);
  });

  it("records vendor_usage ONLY with ZERO quota_ledger debit for all non-terminal caller sources", async () => {
    const db = new InMemoryServerDatabase();
    const cnConfig = loadRegionConfigSet("CN-Region");
    const quotaService = new QuotaService({
      db,
      vendorPricing: cnConfig.vendorPricing,
      creditRates: cnConfig.creditRates,
      quotasConfig: cnConfig.quotas,
      priceVersion: "price-2026-11",
      rateVersion: "rate-2026-11",
    });

    await seedUserAndPeriod(db, {
      userId: "user_untouched",
      regionCode: "CN-Region",
      billingPeriodKey: "2026-11",
      tier: "FREE",
      grantedMc: 30_000,
    });

    const nonTerminalSources: readonly {
      readonly callerSource: CallerSource;
      readonly channel: "llm" | "tts";
      readonly providerId: string;
      readonly modelId: string;
    }[] = [
      {
        callerSource: "admin_feed_summarize",
        channel: "llm",
        providerId: "deepseek",
        modelId: "deepseek-chat",
      },
      {
        callerSource: "admin_feed_warmup",
        channel: "tts",
        providerId: "dashscope",
        modelId: "cosyvoice-v2",
      },
      {
        callerSource: "workbench_tts_audition",
        channel: "tts",
        providerId: "dashscope",
        modelId: "cosyvoice-v2",
      },
      {
        callerSource: "workbench_prompt_evolve",
        channel: "llm",
        providerId: "deepseek",
        modelId: "deepseek-chat",
      },
      {
        callerSource: "ops_llm_probe",
        channel: "llm",
        providerId: "deepseek",
        modelId: "deepseek-chat",
      },
    ];

    for (let i = 0; i < nonTerminalSources.length; i += 1) {
      const item = nonTerminalSources[i];
      if (!item) {
        continue;
      }
      const res = await quotaService.settleCall({
        idempotencyKey: `nonterm:${item.callerSource}:${i}`,
        ephemeralTaskId: "task_nonterm_ops",
        userId: "user_untouched",
        billingPeriodKey: "2026-11",
        callerSource: item.callerSource,
        regionCode: "CN-Region",
        stage: item.channel === "llm" ? "text" : "tts",
        seq: i + 1,
        channel: item.channel,
        providerId: item.providerId,
        modelId: item.modelId,
        metrics:
          item.channel === "llm"
            ? { inputTokens: 10_000, outputTokens: 2_000 }
            : { billedChars: 5_000 },
      });
      expect(res.costMicros).toBeGreaterThan(0);
      expect(res.deltaMc).toBe(0);
    }

    const inspection = await db.withTransaction(async (tx) => {
      const usageRows = await tx.listVendorUsageByTask("task_nonterm_ops");
      const ledgerRows = await tx.listQuotaLedgerEntries("user_untouched", "2026-11");
      const balance = await tx.lockQuotaBalance("user_untouched", "2026-11");
      return { usageRows, ledgerRows, balance };
    });
    expect(inspection.usageRows).toHaveLength(5);
    expect(inspection.ledgerRows).toHaveLength(0);
    expect(inspection.balance?.usedMc).toBe(0);
  });

  it("enforces lock-before-check ordering and handles concurrent settleCall & refund races via Promise.all without lost updates or double billing", async () => {
    const baseDb = new InMemoryServerDatabase();
    const callOrder: string[] = [];
    const spyingDb: typeof baseDb = Object.assign(Object.create(Object.getPrototypeOf(baseDb)), {
      close: () => baseDb.close(),
      withTransaction: <T>(
        fn: (tx: Parameters<Parameters<typeof baseDb.withTransaction>[0]>[0]) => Promise<T>,
      ) =>
        baseDb.withTransaction((tx) => {
          const wrappedTx = new Proxy(tx, {
            get(target, prop) {
              const orig = Reflect.get(target, prop, target);
              if (typeof orig !== "function") {
                return orig;
              }
              if (
                prop === "lockQuotaBalance" ||
                prop === "findVendorUsageByIdempotencyKey" ||
                prop === "findQuotaLedgerByIdempotencyKey"
              ) {
                return (...args: unknown[]) => {
                  callOrder.push(String(prop));
                  return (orig as (...a: unknown[]) => unknown).apply(target, args);
                };
              }
              return (orig as (...a: unknown[]) => unknown).bind(target);
            },
          });
          return fn(wrappedTx);
        }),
    });

    const cnConfig = loadRegionConfigSet("CN-Region");
    const quotaService = new QuotaService({
      db: spyingDb,
      vendorPricing: cnConfig.vendorPricing,
      creditRates: cnConfig.creditRates,
      quotasConfig: cnConfig.quotas,
      priceVersion: "price-2026-11",
      rateVersion: "rate-2026-11",
    });

    await seedUserAndPeriod(baseDb, {
      userId: "user_race_1",
      regionCode: "CN-Region",
      billingPeriodKey: "2026-11",
      tier: "FREE",
      grantedMc: 30_000,
    });

    // 1. Verify lockQuotaBalance precedes idempotency lookup on settleCall
    callOrder.length = 0;
    const initialSettle = await quotaService.settleCall({
      idempotencyKey: "race:order:1",
      ephemeralTaskId: "task_race_order",
      userId: "user_race_1",
      billingPeriodKey: "2026-11",
      callerSource: "client_stream_tts",
      regionCode: "CN-Region",
      stage: "tts",
      seq: 1,
      channel: "tts",
      providerId: "dashscope",
      modelId: "cosyvoice-v2",
      metrics: { billedChars: 1_250 },
    });
    expect(initialSettle.deltaMc).toBe(1_000);
    expect(callOrder.indexOf("lockQuotaBalance")).toBeGreaterThanOrEqual(0);
    expect(callOrder.indexOf("lockQuotaBalance")).toBeLessThan(
      callOrder.indexOf("findVendorUsageByIdempotencyKey"),
    );

    // 2. Verify lockQuotaBalance precedes idempotency lookup on refund
    callOrder.length = 0;
    const firstRefund = await quotaService.refund({
      refundIdempotencyKey: "race:refund:order:1",
      userId: "user_race_1",
      billingPeriodKey: "2026-11",
      originalUsageId: initialSettle.usageId,
      refundMc: 200,
      reason: "order_check",
    });
    expect(firstRefund.duplicated).toBe(false);
    expect(callOrder.indexOf("lockQuotaBalance")).toBeGreaterThanOrEqual(0);
    expect(callOrder.indexOf("lockQuotaBalance")).toBeLessThan(
      callOrder.indexOf("findQuotaLedgerByIdempotencyKey"),
    );

    // 3. Concurrent distinct deductions sum accurately with zero lost updates (8 * 500 mc = 4000 mc)
    const distinctResults = await Promise.all(
      Array.from({ length: 8 }, (_, idx) =>
        quotaService.settleCall({
          idempotencyKey: `race:distinct:${idx}`,
          ephemeralTaskId: "task_race_distinct",
          userId: "user_race_1",
          billingPeriodKey: "2026-11",
          callerSource: "client_stream_tts",
          regionCode: "CN-Region",
          stage: "tts",
          seq: idx + 1,
          channel: "tts",
          providerId: "dashscope",
          modelId: "cosyvoice-v2",
          metrics: { billedChars: 625 },
        }),
      ),
    );
    expect(distinctResults.every((r) => !r.duplicated && r.deltaMc === 500)).toBe(true);

    // 4. Concurrent duplicate settleCall debits strictly ONCE (1 * 500 mc)
    const dupSettleResults = await Promise.all(
      Array.from({ length: 6 }, () =>
        quotaService.settleCall({
          idempotencyKey: "race:dup:same_key",
          ephemeralTaskId: "task_race_dup",
          userId: "user_race_1",
          billingPeriodKey: "2026-11",
          callerSource: "client_stream_tts",
          regionCode: "CN-Region",
          stage: "tts",
          seq: 1,
          channel: "tts",
          providerId: "dashscope",
          modelId: "cosyvoice-v2",
          metrics: { billedChars: 625 },
        }),
      ),
    );
    expect(dupSettleResults.filter((r) => !r.duplicated)).toHaveLength(1);
    expect(dupSettleResults.filter((r) => r.duplicated)).toHaveLength(5);

    // 5. Concurrent duplicate refund refunds strictly ONCE (+300 mc)
    const dupRefundResults = await Promise.all(
      Array.from({ length: 6 }, () =>
        quotaService.refund({
          refundIdempotencyKey: "race:dup:refund_key",
          userId: "user_race_1",
          billingPeriodKey: "2026-11",
          refundMc: 300,
          reason: "dup_refund_race",
        }),
      ),
    );
    expect(dupRefundResults.filter((r) => !r.duplicated)).toHaveLength(1);
    expect(dupRefundResults.filter((r) => r.duplicated)).toHaveLength(5);

    // Final expected balance: 30_000 - 1_000 + 200 - 4_000 - 500 + 300 = 25_000
    const finalPrecheck = await quotaService.precheck("user_race_1", "2026-11");
    expect(finalPrecheck.remainingMc).toBe(25_000);
  });
});

describe("Period scheduler rollover rules (calendar month vs active sub: period & zero negative carryover)", () => {
  it("rolls calendar month fresh with usedMc=0 and zero negative carryover, while NEVER resetting active sub: period on calendar boundary", async () => {
    const db = new InMemoryServerDatabase();
    const cnConfig = loadRegionConfigSet("CN-Region");
    const nov28Ms = Date.UTC(2026, 10, 28, 12, 0, 0);
    const dec02Ms = Date.UTC(2026, 11, 2, 12, 0, 0);
    const dec20Ms = Date.UTC(2026, 11, 20, 12, 0, 0);

    expect(getUtcCalendarMonthKey(nov28Ms)).toBe("2026-11");
    expect(getUtcCalendarMonthKey(dec02Ms)).toBe("2026-12");

    // 1. FREE user went negative in 2026-11 (-500 mc soft-landing)
    await seedUserAndPeriod(db, {
      userId: "user_free_roll",
      regionCode: "CN-Region",
      billingPeriodKey: "2026-11",
      tier: "FREE",
      grantedMc: 30_000,
      usedMc: 30_500,
      nowEpochMs: nov28Ms,
    });

    const decFree = await ensureCurrentBillingPeriod(db, {
      userId: "user_free_roll",
      tier: "FREE",
      rateVersion: "rate-2026-12",
      quotasConfig: cnConfig.quotas,
      nowEpochMs: dec02Ms,
    });
    expect(decFree.rolledOver).toBe(true);
    expect(decFree.balance.billingPeriodKey).toBe("2026-12");
    expect(decFree.balance.grantedMc).toBe(cnConfig.quotas.tiers.FREE.period_pool_mc);
    expect(decFree.balance.usedMc).toBe(0);
    expect(decFree.balance.adjustmentMc).toBe(0);

    // 2. Paid PLUS user in active sub: period crossing Nov->Dec calendar boundary
    await seedUserAndPeriod(db, {
      userId: "user_sub_active",
      regionCode: "CN-Region",
      billingPeriodKey: "sub:apple_tx_1001",
      tier: "PLUS",
      grantedMc: cnConfig.quotas.tiers.PLUS.period_pool_mc,
      usedMc: 120_000,
      nowEpochMs: nov28Ms,
    });

    const activeAcrossCalendar = await ensureCurrentBillingPeriod(db, {
      userId: "user_sub_active",
      tier: "PLUS",
      rateVersion: "rate-2026-12",
      quotasConfig: cnConfig.quotas,
      nowEpochMs: dec02Ms,
      activeSubscription: {
        billingPeriodKey: "sub:apple_tx_1001",
        tier: "PLUS",
        expiresAtEpochMs: Date.UTC(2026, 11, 15, 0, 0, 0),
      },
    });
    expect(activeAcrossCalendar.rolledOver).toBe(false);
    expect(activeAcrossCalendar.balance.billingPeriodKey).toBe("sub:apple_tx_1001");
    expect(activeAcrossCalendar.balance.usedMc).toBe(120_000);

    // 3. Explicit subscription renewal rolls to new sub: cycle fresh at grantedMc with usedMc=0
    const renewedSub = await rolloverSubscriptionPeriod(db, {
      userId: "user_sub_active",
      tier: "PLUS",
      billingPeriodKey: "sub:apple_tx_1002",
      rateVersion: "rate-2026-12",
      quotasConfig: cnConfig.quotas,
      nowEpochMs: dec20Ms,
    });
    expect(renewedSub.rolledOver).toBe(true);
    expect(renewedSub.balance.billingPeriodKey).toBe("sub:apple_tx_1002");
    expect(renewedSub.balance.grantedMc).toBe(cnConfig.quotas.tiers.PLUS.period_pool_mc);
    expect(renewedSub.balance.usedMc).toBe(0);
  });
});
