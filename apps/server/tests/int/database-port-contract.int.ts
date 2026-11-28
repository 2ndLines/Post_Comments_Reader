/**
 * ServerDatabasePort contract suite.
 *
 * The same behavioural cases run against the in-memory test double AND a real
 * PostgreSQL 16 instance (Testcontainers, dynamic host port). This proves the
 * double matches production semantics and exercises the real SQL paths
 * (row locks, unique constraints, ON CONFLICT guards, rollback) that the
 * in-memory implementation cannot interleave.
 *
 * Docker unavailable -> the Postgres backend is skipped with a warning, unless
 * PCR_REQUIRE_REAL_DB=1 (nightly gate), in which case the file fails.
 */
import fs from "node:fs";
import path from "node:path";
import { setTimeout as sleepMs } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import pg from "pg";
import { getContainerRuntimeClient } from "testcontainers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QuotaService } from "../../src/modules/quota/index.ts";
import { loadRegionConfigSet } from "../../src/platform/config/config-loader.ts";
import { InMemoryServerDatabase } from "../../src/platform/db/in-memory-db.ts";
import { PostgresServerDatabase } from "../../src/platform/db/postgres-db.ts";
import {
  type CacheIndexRecord,
  PrivateCacheForbiddenError,
  type QuotaLedgerRecord,
  type ServerDatabasePort,
  type VendorUsageRecord,
} from "../../src/platform/db/uow.ts";

const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const MIGRATIONS_DIR = path.join(SERVER_ROOT, "drizzle");
const POSTGRES_IMAGE = "postgres:16-alpine";
const CONTAINER_START_TIMEOUT_MS = 180_000;
const FIXED_NOW = new Date(1_764_100_000_000);
const PERIOD_KEY = "2026-11";

async function probeContainerRuntime(): Promise<boolean> {
  try {
    await getContainerRuntimeClient();
    return true;
  } catch {
    return false;
  }
}

const dockerAvailable = await probeContainerRuntime();
if (!dockerAvailable && process.env.PCR_REQUIRE_REAL_DB === "1") {
  throw new Error("PCR_REQUIRE_REAL_DB=1 but no container runtime is reachable for Postgres tests");
}
if (!dockerAvailable) {
  console.warn("[database-port-contract] Docker unavailable: Postgres backend SKIPPED");
}

let idCounter = 0;
function uniqueId(prefix: string): string {
  idCounter += 1;
  return `${prefix}_${process.pid}_${Date.now().toString(36)}_${idCounter}`;
}

function listMigrationFiles(): string[] {
  return fs
    .readdirSync(MIGRATIONS_DIR)
    .filter((name) => /^\d{4}_.+\.sql$/.test(name))
    .sort()
    .map((name) => path.join(MIGRATIONS_DIR, name));
}

async function applyMigrations(connectionString: string): Promise<void> {
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    for (const file of listMigrationFiles()) {
      await client.query(fs.readFileSync(file, "utf8"));
    }
  } finally {
    await client.end();
  }
}

interface BackendHandle {
  readonly db: ServerDatabasePort;
  readonly dispose: () => Promise<void>;
}

interface BackendFactory {
  readonly name: string;
  readonly start: () => Promise<BackendHandle>;
}

async function startPostgresBackend(): Promise<BackendHandle> {
  const container: StartedPostgreSqlContainer = await new PostgreSqlContainer(
    POSTGRES_IMAGE,
  ).start();
  const connectionString = container.getConnectionUri();
  await applyMigrations(connectionString);
  const db = PostgresServerDatabase.fromConfig({ connectionString, maxConnections: 12 });
  return {
    db,
    dispose: async () => {
      await db.close();
      await container.stop();
    },
  };
}

const BACKENDS: BackendFactory[] = [
  {
    name: "in-memory",
    start: async () => {
      const db = new InMemoryServerDatabase();
      return { db, dispose: () => db.close() };
    },
  },
  ...(dockerAvailable ? [{ name: "postgres", start: startPostgresBackend }] : []),
];

async function seedUserWithBalance(
  db: ServerDatabasePort,
  userId: string,
  grantedMc = 1_000_000,
): Promise<void> {
  await db.withTransaction(async (tx) => {
    await tx.createUser({
      userId,
      homeRegion: "CN-Region",
      status: "ACTIVE",
      supportCode: `SUP-${userId}`,
      emailHash: null,
      emailEnc: null,
      createdAt: FIXED_NOW,
      erasedAt: null,
    });
    await tx.upsertQuotaBalance({
      userId,
      billingPeriodKey: PERIOD_KEY,
      tier: "FREE",
      rateVersion: "rates-v1",
      grantedMc,
      usedMc: 0,
      adjustmentMc: 0,
      updatedAt: FIXED_NOW,
    });
  });
}

function buildVendorUsage(idempotencyKey: string): VendorUsageRecord {
  return {
    usageId: uniqueId("usage"),
    idempotencyKey,
    ephemeralTaskId: uniqueId("task"),
    callerSource: "client_stream_tts",
    regionCode: "CN-Region",
    stage: "tts",
    seq: 1,
    channel: "tts",
    providerId: "dashscope",
    modelId: "cosyvoice-v2",
    priceVersion: "price-2026-11",
    failoverFrom: null,
    inputTokens: 0,
    outputTokens: 0,
    cachedInputTokens: 0,
    billedChars: 100,
    billedTokens: 0,
    audioDurationMs: 0,
    costMicros: 10,
    currency: "CNY",
    savedCostMicros: 0,
    createdAt: FIXED_NOW,
  };
}

function buildLedgerEntry(userId: string, idempotencyKey: string): QuotaLedgerRecord {
  return {
    entryId: uniqueId("entry"),
    userId,
    billingPeriodKey: PERIOD_KEY,
    usageId: null,
    idempotencyKey,
    stage: "tts",
    deltaMc: 100,
    reason: "contract_test",
    rateVersion: "rates-v1",
    createdAt: FIXED_NOW,
  };
}

function buildPrivateCacheRecord(cacheKey: string, accountScopeHash: string): CacheIndexRecord {
  return {
    cacheKey,
    cacheDomain: "PRIVATE",
    artifactKind: "AUDIO_SLICE",
    accountScopeHash,
    objectKey: uniqueId("obj"),
    providerId: "dashscope",
    resolvedVoiceId: null,
    audioDurationMs: 1_000,
    audioBytes: 2_048,
    payloadBytes: 0,
    serverTextSha256: "a".repeat(64),
    audioSha256: null,
    expiresAt: new Date(FIXED_NOW.getTime() + 86_400_000),
    lastAccessedAt: FIXED_NOW,
    createdAt: FIXED_NOW,
  };
}

async function readUsedMc(db: ServerDatabasePort, userId: string): Promise<number> {
  const balance = await db.withTransaction((tx) => tx.lockQuotaBalance(userId, PERIOD_KEY));
  return balance?.usedMc ?? Number.NaN;
}

function buildQuotaService(db: ServerDatabasePort): QuotaService {
  const cnConfig = loadRegionConfigSet("CN-Region");
  return new QuotaService({
    db,
    vendorPricing: cnConfig.vendorPricing,
    creditRates: cnConfig.creditRates,
    quotasConfig: cnConfig.quotas,
    priceVersion: "price-2026-11",
    rateVersion: "rate-2026-11",
  });
}

function settleTtsCall(service: QuotaService, userId: string, idempotencyKey: string) {
  return service.settleCall({
    idempotencyKey,
    ephemeralTaskId: uniqueId("task"),
    userId,
    billingPeriodKey: PERIOD_KEY,
    callerSource: "client_stream_tts",
    regionCode: "CN-Region",
    stage: "tts",
    seq: 1,
    channel: "tts",
    providerId: "dashscope",
    modelId: "cosyvoice-v2",
    metrics: { billedChars: 1_250 },
  });
}

describe.each(BACKENDS)("ServerDatabasePort contract [$name]", (backend) => {
  let handle: BackendHandle | null = null;

  function db(): ServerDatabasePort {
    if (handle === null) {
      throw new Error("backend not started");
    }
    return handle.db;
  }

  beforeAll(async () => {
    handle = await backend.start();
  }, CONTAINER_START_TIMEOUT_MS);

  afterAll(async () => {
    await handle?.dispose();
  });

  it("commits on success and rolls back every write when the transaction throws", async () => {
    const committedUser = uniqueId("user_commit");
    await seedUserWithBalance(db(), committedUser);

    const rolledBackUser = uniqueId("user_rollback");
    await expect(
      db().withTransaction(async (tx) => {
        await tx.createUser({
          userId: rolledBackUser,
          homeRegion: "CN-Region",
          status: "ACTIVE",
          supportCode: `SUP-${rolledBackUser}`,
          emailHash: null,
          emailEnc: null,
          createdAt: FIXED_NOW,
          erasedAt: null,
        });
        await tx.incrementQuotaBalanceAdjustment(committedUser, PERIOD_KEY, 500, FIXED_NOW);
        throw new Error("FORCED_ROLLBACK");
      }),
    ).rejects.toThrow("FORCED_ROLLBACK");

    const [rolledBack, committedBalance] = await db().withTransaction(async (tx) =>
      Promise.all([
        tx.findUserById(rolledBackUser),
        tx.lockQuotaBalance(committedUser, PERIOD_KEY),
      ]),
    );
    expect(rolledBack).toBeNull();
    expect(committedBalance?.adjustmentMc).toBe(0);
  });

  it("rejects a duplicate quota ledger idempotency key and keeps exactly one entry", async () => {
    const userId = uniqueId("user_ledger");
    await seedUserWithBalance(db(), userId);
    const key = uniqueId("ledger_key");

    await db().withTransaction((tx) => tx.insertQuotaLedgerEntry(buildLedgerEntry(userId, key)));
    await expect(
      db().withTransaction((tx) => tx.insertQuotaLedgerEntry(buildLedgerEntry(userId, key))),
    ).rejects.toThrow();

    const entries = await db().withTransaction((tx) =>
      tx.listQuotaLedgerEntries(userId, PERIOD_KEY),
    );
    expect(entries.filter((entry) => entry.idempotencyKey === key)).toHaveLength(1);
    expect(entries[0]?.deltaMc).toBe(100);
  });

  it("rejects a duplicate vendor usage idempotency key", async () => {
    const key = uniqueId("usage_key");
    await db().withTransaction((tx) => tx.insertVendorUsage(buildVendorUsage(key)));
    await expect(
      db().withTransaction((tx) => tx.insertVendorUsage(buildVendorUsage(key))),
    ).rejects.toThrow();
    const found = await db().withTransaction((tx) => tx.findVendorUsageByIdempotencyKey(key));
    expect(found?.costMicros).toBe(10);
  });

  it("loses no concurrent incrementQuotaBalanceAdjustment updates", async () => {
    const userId = uniqueId("user_increment");
    await seedUserWithBalance(db(), userId);

    await Promise.all(
      Array.from({ length: 20 }, () =>
        db().withTransaction((tx) =>
          tx.incrementQuotaBalanceAdjustment(userId, PERIOD_KEY, 10, FIXED_NOW),
        ),
      ),
    );

    const balance = await db().withTransaction((tx) => tx.lockQuotaBalance(userId, PERIOD_KEY));
    expect(balance?.adjustmentMc).toBe(200);
  });

  it("serializes lock-read-modify-write on lockQuotaBalance under concurrency", async () => {
    const userId = uniqueId("user_lock");
    await seedUserWithBalance(db(), userId);

    await Promise.all(
      Array.from({ length: 10 }, () =>
        db().withTransaction(async (tx) => {
          const locked = await tx.lockQuotaBalance(userId, PERIOD_KEY);
          const currentUsedMc = locked?.usedMc ?? 0;
          // Widen the race window: without a real row lock, readers overlap here.
          await sleepMs(5);
          await tx.updateQuotaBalanceUsage(
            userId,
            PERIOD_KEY,
            currentUsedMc + 100,
            locked?.adjustmentMc ?? 0,
            FIXED_NOW,
          );
        }),
      ),
    );

    expect(await readUsedMc(db(), userId)).toBe(1_000);
  });

  it("refuses a cross-account overwrite of a PRIVATE cache key", async () => {
    const cacheKey = uniqueId("cache");
    await db().withTransaction((tx) =>
      tx.upsertCacheIndex(buildPrivateCacheRecord(cacheKey, "scope_owner")),
    );
    await expect(
      db().withTransaction((tx) =>
        tx.upsertCacheIndex(buildPrivateCacheRecord(cacheKey, "scope_intruder")),
      ),
    ).rejects.toBeInstanceOf(PrivateCacheForbiddenError);

    const stored = await db().withTransaction((tx) => tx.findCacheIndexByKey(cacheKey));
    expect(stored?.accountScopeHash).toBe("scope_owner");
  });

  it("rejects insertUserKeyIfAbsent when the account scope hash belongs to another user", async () => {
    const ownerId = uniqueId("user_scope_owner");
    const otherId = uniqueId("user_scope_other");
    await seedUserWithBalance(db(), ownerId);
    await seedUserWithBalance(db(), otherId);
    const sharedScope = `scope_${ownerId}`;
    const keyFor = (userId: string) => ({
      userId,
      accountScopeHash: sharedScope,
      wrappedDekB64: `dek_${userId}`,
      kmsKeyId: "kms-key-1",
      keyVersion: 1,
      createdAt: FIXED_NOW,
    });

    await db().withTransaction((tx) => tx.insertUserKeyIfAbsent(keyFor(ownerId)));
    await expect(
      db().withTransaction((tx) => tx.insertUserKeyIfAbsent(keyFor(otherId))),
    ).rejects.toThrow();
    const otherKey = await db().withTransaction((tx) => tx.findUserKeyByUserId(otherId));
    expect(otherKey).toBeNull();
  });

  it("keeps the first wrapped DEK when insertUserKeyIfAbsent races", async () => {
    const userId = uniqueId("user_key");
    await seedUserWithBalance(db(), userId);

    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) =>
        db().withTransaction((tx) =>
          tx.insertUserKeyIfAbsent({
            userId,
            accountScopeHash: `scope_${userId}`,
            wrappedDekB64: `dek_${index}`,
            kmsKeyId: "kms-key-1",
            keyVersion: 1,
            createdAt: FIXED_NOW,
          }),
        ),
      ),
    );

    const distinctDeks = new Set(results.map((row) => row.wrappedDekB64));
    expect(distinctDeks.size).toBe(1);
  });

  it("revokeAllUserSessions counts only sessions that were still active", async () => {
    const userId = uniqueId("user_sessions");
    await seedUserWithBalance(db(), userId);
    const expiresAt = new Date(FIXED_NOW.getTime() + 3_600_000);

    await db().withTransaction(async (tx) => {
      for (const revokedAt of [null, null, FIXED_NOW]) {
        await tx.createSession({
          sessionId: uniqueId("session"),
          userId,
          refreshTokenHash: uniqueId("rth"),
          sessionKeyEnc: "enc",
          revokedAt,
          expiresAt,
          createdAt: FIXED_NOW,
        });
      }
    });

    const revoked = await db().withTransaction((tx) => tx.revokeAllUserSessions(userId, FIXED_NOW));
    expect(revoked).toBe(2);
  });

  it("QuotaService: concurrent distinct settleCall debits sum with no lost updates", async () => {
    const userId = uniqueId("user_settle");
    await seedUserWithBalance(db(), userId);
    const service = buildQuotaService(db());

    const results = await Promise.all(
      Array.from({ length: 8 }, () => settleTtsCall(service, userId, uniqueId("settle"))),
    );

    expect(results.every((result) => !result.duplicated)).toBe(true);
    expect(await readUsedMc(db(), userId)).toBe(8_000);
  });

  it("QuotaService: concurrent settleCall replays of one idempotency key bill exactly once", async () => {
    const userId = uniqueId("user_replay");
    await seedUserWithBalance(db(), userId);
    const service = buildQuotaService(db());
    const key = uniqueId("replay");

    const results = await Promise.all(
      Array.from({ length: 5 }, () => settleTtsCall(service, userId, key)),
    );

    expect(results.filter((result) => !result.duplicated)).toHaveLength(1);
    expect(new Set(results.map((result) => result.usageId)).size).toBe(1);
    expect(await readUsedMc(db(), userId)).toBe(1_000);
  });
});
