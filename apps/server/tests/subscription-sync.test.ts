import { describe, expect, it } from "vitest";
import {
  computeNextQuotaResetEpochMs,
  computeRemainingQuotaPct,
} from "../src/modules/client-gateway/quota-display.ts";
import {
  DEFAULT_DEV_ACCOUNT_SCOPE_PEPPER,
  DEFAULT_DEV_EMAIL_HASH_PEPPER,
  SessionAuthService,
} from "../src/modules/client-gateway/session-auth.ts";
import {
  createLocalHmacStoreKitVerifier,
  mapProductIdToTier,
  type StoreKitTransactionVerifierPort,
  SubscriptionSyncService,
  signLocalDevStoreKitJws,
} from "../src/modules/client-gateway/subscription-sync-service.ts";
import {
  type AuthenticatedClient,
  ClientGatewayError,
} from "../src/modules/client-gateway/types.ts";
import { getUtcCalendarMonthKey } from "../src/modules/quota/period-scheduler.ts";
import { loadRegionConfigSet } from "../src/platform/config/config-loader.ts";
import { InMemoryServerDatabase } from "../src/platform/db/in-memory-db.ts";
import {
  computeAccountScopeHash,
  EnvelopeEncryptionService,
  LocalAesMasterKeyWrapper,
} from "../src/platform/kms/envelope-kms.ts";

const TEST_JWS_SECRET = "test-storekit-jws-hmac-secret-2026";
const FIXED_NOW_MS = Date.UTC(2026, 10, 15, 12, 0, 0);

async function createTestHarness(options?: {
  readonly verifier?: StoreKitTransactionVerifierPort;
  readonly nowMs?: () => number;
  readonly env?: NodeJS.ProcessEnv;
}) {
  const nowMs = options?.nowMs ?? (() => FIXED_NOW_MS);
  const regionConfig = loadRegionConfigSet("Global-Region");
  const db = new InMemoryServerDatabase();
  const masterKey = Buffer.alloc(32, 7);
  const kms = new EnvelopeEncryptionService({
    db,
    kms: new LocalAesMasterKeyWrapper({
      activeKmsKeyId: "test-kms-v1",
      masterKeysById: new Map([["test-kms-v1", masterKey]]),
    }),
    dekCacheTtlMs: 60_000,
    nowMs,
  });
  const rateVersion = `rate-${regionConfig.creditRates.effective_from_epoch_ms}`;
  const sessionAuth = new SessionAuthService({
    db,
    kms,
    quotasConfig: regionConfig.quotas,
    regionCode: "Global-Region",
    rateVersion,
    emailHashPepper: DEFAULT_DEV_EMAIL_HASH_PEPPER,
    accountScopePepper: DEFAULT_DEV_ACCOUNT_SCOPE_PEPPER,
    nowMs,
  });

  const user = await sessionAuth.findOrCreateUserByEmail(
    "subscriber@example.com",
    "Global-Region",
    "FREE",
  );
  const periodKey = getUtcCalendarMonthKey(nowMs());
  const client: AuthenticatedClient = {
    userId: user.userId,
    sessionId: "ses_test_sub_sync",
    regionCode: "Global-Region",
    supportCode: user.supportCode,
    accountScopeHash: computeAccountScopeHash(user.userId, DEFAULT_DEV_ACCOUNT_SCOPE_PEPPER),
    billingPeriodKey: periodKey,
    tier: "FREE",
  };

  const service = new SubscriptionSyncService({
    db,
    sessionAuth,
    quotasConfig: regionConfig.quotas,
    rateVersion,
    ...(options?.verifier !== undefined
      ? { verifier: options.verifier }
      : { verifier: createLocalHmacStoreKitVerifier(TEST_JWS_SECRET) }),
    nowMs,
    ...(options?.env !== undefined ? { env: options.env } : {}),
  });

  return { db, sessionAuth, regionConfig, user, client, periodKey, service };
}

describe("SubscriptionSyncService (StoreKit 2 sync, idempotency, negative clamp)", () => {
  it("maps standard monthly and yearly product IDs and rejects unknown IDs", () => {
    expect(mapProductIdToTier("com.pcr.sub.plus.monthly")).toBe("PLUS");
    expect(mapProductIdToTier("com.pcr.sub.plus.yearly")).toBe("PLUS");
    expect(mapProductIdToTier("com.pcr.sub.pro.monthly")).toBe("PRO");
    expect(mapProductIdToTier("com.pcr.sub.pro.yearly")).toBe("PRO");
    expect(mapProductIdToTier("com.pcr.sub.unknown.monthly")).toBeNull();
  });

  it("upgrades FREE -> PLUS -> PRO while preserving usedMc and returning fresh quota pct", async () => {
    const { db, regionConfig, client, periodKey, service } = await createTestHarness();
    const initialUsedMc = 12_500;
    await db.withTransaction((tx) =>
      tx.updateQuotaBalanceUsage(
        client.userId,
        periodKey,
        initialUsedMc,
        0,
        new Date(FIXED_NOW_MS),
      ),
    );

    const plusJws = signLocalDevStoreKitJws(
      {
        transactionId: "tx_plus_001",
        productId: "com.pcr.sub.plus.monthly",
        environment: "Sandbox",
      },
      TEST_JWS_SECRET,
    );
    const plusResult = await service.syncTransaction(client, {
      signed_transaction_jws: plusJws,
      product_id: "com.pcr.sub.plus.monthly",
      transaction_id: "tx_plus_001",
      environment: "Sandbox",
    });

    const plusGrantedMc = regionConfig.quotas.tiers.PLUS.period_pool_mc;
    const expectedPlusRemainingMc = plusGrantedMc - initialUsedMc;
    expect(plusResult.synced).toBe(true);
    expect(plusResult.idempotent_replay).toBe(false);
    expect(plusResult.account.tier).toBe("PLUS");
    expect(plusResult.account.granted_mc).toBe(plusGrantedMc);
    expect(plusResult.account.remaining_mc).toBe(expectedPlusRemainingMc);
    expect(plusResult.account.remaining_quota_pct).toBe(
      computeRemainingQuotaPct(expectedPlusRemainingMc, plusGrantedMc),
    );
    expect(plusResult.account.quota_reset_at_epoch_ms).toBe(
      computeNextQuotaResetEpochMs(FIXED_NOW_MS),
    );

    const proJws = signLocalDevStoreKitJws(
      {
        transactionId: "tx_pro_002",
        productId: "com.pcr.sub.pro.monthly",
        environment: "Production",
      },
      TEST_JWS_SECRET,
    );
    const proResult = await service.syncTransaction(client, {
      signed_transaction_jws: proJws,
      product_id: "com.pcr.sub.pro.monthly",
      transaction_id: "tx_pro_002",
      environment: "Production",
    });

    const proGrantedMc = regionConfig.quotas.tiers.PRO.period_pool_mc;
    const expectedProRemainingMc = proGrantedMc - initialUsedMc;
    expect(proResult.synced).toBe(true);
    expect(proResult.idempotent_replay).toBe(false);
    expect(proResult.account.tier).toBe("PRO");
    expect(proResult.account.granted_mc).toBe(proGrantedMc);
    expect(proResult.account.remaining_mc).toBe(expectedProRemainingMc);
    expect(proResult.account.remaining_quota_pct).toBe(
      computeRemainingQuotaPct(expectedProRemainingMc, proGrantedMc),
    );

    const persisted = await db.withTransaction((tx) =>
      tx.lockQuotaBalance(client.userId, periodKey),
    );
    expect(persisted?.tier).toBe("PRO");
    expect(persisted?.usedMc).toBe(initialUsedMc);
    expect(persisted?.grantedMc).toBe(proGrantedMc);
  });

  it("handles idempotent replay of the same transaction_id without duplicate mutations", async () => {
    const { db, client, periodKey, service } = await createTestHarness();
    const jws = signLocalDevStoreKitJws(
      {
        transactionId: "tx_idem_100",
        productId: "com.pcr.sub.plus.monthly",
        environment: "Sandbox",
      },
      TEST_JWS_SECRET,
    );
    const body = {
      signed_transaction_jws: jws,
      product_id: "com.pcr.sub.plus.monthly",
      transaction_id: "tx_idem_100",
      environment: "Sandbox",
    };

    const first = await service.syncTransaction(client, body);
    const second = await service.syncTransaction(client, body);

    expect(first.idempotent_replay).toBe(false);
    expect(second.idempotent_replay).toBe(true);
    expect(second.account.tier).toBe("PLUS");
    expect(second.account.granted_mc).toBe(first.account.granted_mc);

    const ledgerEntries = await db.withTransaction((tx) =>
      tx.listQuotaLedgerEntries(client.userId, periodKey),
    );
    expect(ledgerEntries).toHaveLength(1);
  });

  it("rejects cross-account replay of an already claimed transaction_id with 409", async () => {
    const { sessionAuth, client, periodKey, service } = await createTestHarness();
    const otherUser = await sessionAuth.findOrCreateUserByEmail(
      "other@example.com",
      "Global-Region",
      "FREE",
    );
    const otherClient: AuthenticatedClient = {
      userId: otherUser.userId,
      sessionId: "ses_other",
      regionCode: "Global-Region",
      supportCode: otherUser.supportCode,
      accountScopeHash: computeAccountScopeHash(otherUser.userId, DEFAULT_DEV_ACCOUNT_SCOPE_PEPPER),
      billingPeriodKey: periodKey,
      tier: "FREE",
    };

    const jws = signLocalDevStoreKitJws(
      {
        transactionId: "tx_shared_999",
        productId: "com.pcr.sub.plus.monthly",
        environment: "Production",
      },
      TEST_JWS_SECRET,
    );
    const payload = {
      signed_transaction_jws: jws,
      product_id: "com.pcr.sub.plus.monthly",
      transaction_id: "tx_shared_999",
      environment: "Production",
    };

    await service.syncTransaction(client, payload);
    await expect(service.syncTransaction(otherClient, payload)).rejects.toMatchObject({
      statusCode: 409,
      errorCode: "REVISION_CONFLICT",
    });
  });

  it("clamps negative remaining balance to 0 mc and 0% when usedMc exceeds tier grantedMc", async () => {
    const { db, regionConfig, client, periodKey, service } = await createTestHarness();
    const plusGrantedMc = regionConfig.quotas.tiers.PLUS.period_pool_mc;
    const overusedMc = plusGrantedMc + 50_000;
    await db.withTransaction((tx) =>
      tx.updateQuotaBalanceUsage(client.userId, periodKey, overusedMc, 0, new Date(FIXED_NOW_MS)),
    );

    const jws = signLocalDevStoreKitJws(
      {
        transactionId: "tx_overused_001",
        productId: "com.pcr.sub.plus.monthly",
        environment: "Production",
      },
      TEST_JWS_SECRET,
    );
    const result = await service.syncTransaction(client, {
      signed_transaction_jws: jws,
      product_id: "com.pcr.sub.plus.monthly",
      transaction_id: "tx_overused_001",
      environment: "Production",
    });

    expect(result.account.tier).toBe("PLUS");
    expect(result.account.remaining_mc).toBe(0);
    expect(result.account.remaining_quota_pct).toBe(0);

    const persisted = await db.withTransaction((tx) =>
      tx.lockQuotaBalance(client.userId, periodKey),
    );
    expect(persisted?.usedMc).toBe(overusedMc);
  });

  it("downgrades tier to FREE when verified transaction is revoked while clamping to 0%", async () => {
    const { db, regionConfig, client, periodKey, service } = await createTestHarness({
      verifier: {
        async verifySignedTransaction(input) {
          return {
            transactionId: input.transactionId,
            productId: input.productId,
            environment: input.environment,
            revokedAtEpochMs: FIXED_NOW_MS - 1_000,
          };
        },
      },
    });
    const freeGrantedMc = regionConfig.quotas.tiers.FREE.period_pool_mc;
    await db.withTransaction((tx) =>
      tx.upsertQuotaBalance({
        userId: client.userId,
        billingPeriodKey: periodKey,
        tier: "PRO",
        rateVersion: "rate-1",
        grantedMc: regionConfig.quotas.tiers.PRO.period_pool_mc,
        usedMc: freeGrantedMc + 5_000,
        adjustmentMc: 0,
        updatedAt: new Date(FIXED_NOW_MS),
      }),
    );

    const result = await service.syncTransaction(client, {
      signed_transaction_jws: "eyJhbGciOiJIUzI1NiJ9.eyJ0eCI6ImFsdCJ9.valid_mock_signature_1234",
      product_id: "com.pcr.sub.pro.monthly",
      transaction_id: "tx_revoked_01",
      environment: "Production",
    });

    expect(result.account.tier).toBe("FREE");
    expect(result.account.granted_mc).toBe(freeGrantedMc);
    expect(result.account.remaining_mc).toBe(0);
    expect(result.account.remaining_quota_pct).toBe(0);
  });

  it("rejects malformed payloads, unknown product IDs, tampered signatures, and erased users", async () => {
    const { db, client, service } = await createTestHarness();

    await expect(service.syncTransaction(client, null)).rejects.toBeInstanceOf(ClientGatewayError);
    await expect(
      service.syncTransaction(client, {
        signed_transaction_jws: "short",
        product_id: "com.pcr.sub.plus.monthly",
        transaction_id: "tx_bad_1",
        environment: "Sandbox",
      }),
    ).rejects.toMatchObject({ statusCode: 400, errorCode: "INVALID_PAYLOAD" });

    const unknownProductJws = signLocalDevStoreKitJws(
      {
        transactionId: "tx_unknown_1",
        productId: "com.pcr.sub.enterprise.monthly",
        environment: "Sandbox",
      },
      TEST_JWS_SECRET,
    );
    await expect(
      service.syncTransaction(client, {
        signed_transaction_jws: unknownProductJws,
        product_id: "com.pcr.sub.enterprise.monthly",
        transaction_id: "tx_unknown_1",
        environment: "Sandbox",
      }),
    ).rejects.toMatchObject({ statusCode: 400, errorCode: "INVALID_PAYLOAD" });

    const tamperedJws = `${signLocalDevStoreKitJws(
      {
        transactionId: "tx_tampered_1",
        productId: "com.pcr.sub.plus.monthly",
        environment: "Sandbox",
      },
      TEST_JWS_SECRET,
    )}tampered`;
    await expect(
      service.syncTransaction(client, {
        signed_transaction_jws: tamperedJws,
        product_id: "com.pcr.sub.plus.monthly",
        transaction_id: "tx_tampered_1",
        environment: "Sandbox",
      }),
    ).rejects.toMatchObject({ statusCode: 400, errorCode: "INVALID_PAYLOAD" });

    await db.withTransaction((tx) => tx.markUserErased(client.userId, new Date(FIXED_NOW_MS)));
    const validJws = signLocalDevStoreKitJws(
      {
        transactionId: "tx_erased_user_1",
        productId: "com.pcr.sub.plus.monthly",
        environment: "Sandbox",
      },
      TEST_JWS_SECRET,
    );
    await expect(
      service.syncTransaction(client, {
        signed_transaction_jws: validJws,
        product_id: "com.pcr.sub.plus.monthly",
        transaction_id: "tx_erased_user_1",
        environment: "Sandbox",
      }),
    ).rejects.toMatchObject({ statusCode: 401, errorCode: "AUTH_REVOKED" });
  });

  it("fails closed in production when no StoreKit verifier is configured", async () => {
    const regionConfig = loadRegionConfigSet("Global-Region");
    const db = new InMemoryServerDatabase();
    const rateVersion = `rate-${regionConfig.creditRates.effective_from_epoch_ms}`;
    const service = new SubscriptionSyncService({
      db,
      quotasConfig: regionConfig.quotas,
      rateVersion,
      env: { NODE_ENV: "production" },
      nowMs: () => FIXED_NOW_MS,
    });

    const jws = signLocalDevStoreKitJws(
      {
        transactionId: "tx_prod_fail_closed",
        productId: "com.pcr.sub.plus.monthly",
        environment: "Production",
      },
      TEST_JWS_SECRET,
    );
    await expect(
      service.syncTransaction(
        {
          userId: "usr_prod_1",
          sessionId: "ses_1",
          regionCode: "Global-Region",
          supportCode: "SUP-ABCD-123",
          accountScopeHash: "a".repeat(64),
          billingPeriodKey: "2026-11",
          tier: "FREE",
        },
        {
          signed_transaction_jws: jws,
          product_id: "com.pcr.sub.plus.monthly",
          transaction_id: "tx_prod_fail_closed",
          environment: "Production",
        },
      ),
    ).rejects.toMatchObject({ statusCode: 503, errorCode: "SERVICE_UNAVAILABLE" });
  });
});
