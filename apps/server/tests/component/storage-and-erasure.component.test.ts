import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AccountErasureService, verifyActiveSession } from "../../src/modules/erasure/index.ts";
import {
  computeAccountScopeHash,
  DailyFupExceededError,
  DailyFupLimiter,
  DekNotFoundError,
  DualDomainCacheRepository,
  EnvelopeEncryptionService,
  InMemoryObjectStorage,
  InMemoryRedisAdapter,
  InMemoryServerDatabase,
  KmsCryptoError,
  LocalAesMasterKeyWrapper,
  type ObjectStoragePort,
  PrivateCacheForbiddenError,
  ReplayNonceRejectedError,
  ReplayNonceStore,
  S3CompatibleObjectStorage,
  SessionAuthError,
  SingleFlightCoordinator,
  schema,
  TokenBucketRateLimiter,
} from "../../src/platform/index.ts";

const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

interface TestClock {
  nowMs: () => number;
  advanceMs: (deltaMs: number) => void;
}

function createTestClock(initialEpochMs = Date.UTC(2026, 10, 26, 12, 0, 0)): TestClock {
  let currentMs = initialEpochMs;
  return {
    nowMs: () => currentMs,
    advanceMs: (deltaMs: number) => {
      currentMs += deltaMs;
    },
  };
}

function sha256Hex(input: string | Uint8Array): string {
  return crypto.createHash("sha256").update(input).digest("hex");
}

function createHarness(overrides?: {
  pubTtlHours?: number;
  privTtlHours?: number;
  pubMaxBytes?: number;
  privMaxBytes?: number;
}) {
  const clock = createTestClock();
  const db = new InMemoryServerDatabase();
  const redis = new InMemoryRedisAdapter({ nowMs: clock.nowMs });
  const storage = new InMemoryObjectStorage();
  const masterKeyBytes = crypto.randomBytes(32);
  const kmsWrapper = new LocalAesMasterKeyWrapper({
    activeKmsKeyId: "kms-local-v1",
    masterKeysById: new Map([["kms-local-v1", masterKeyBytes]]),
  });
  const kms = new EnvelopeEncryptionService({
    db,
    kms: kmsWrapper,
    dekCacheTtlMs: 60_000,
    dekCacheMaxEntries: 128,
    nowMs: clock.nowMs,
  });
  const singleFlight = new SingleFlightCoordinator({
    redis,
    lockTtlMs: 5_000,
    pollIntervalMs: 10,
    waitTimeoutMs: 2_000,
  });
  const cacheRepo = new DualDomainCacheRepository({
    db,
    storage,
    kms,
    singleFlight,
    config: {
      publicBucket: "pcr-public-bucket",
      privateBucket: "pcr-private-bucket",
      pubTtlHours: overrides?.pubTtlHours ?? 24,
      privTtlHours: overrides?.privTtlHours ?? 12,
      pubMaxBytes: overrides?.pubMaxBytes ?? 1_048_576,
      privMaxBytes: overrides?.privMaxBytes ?? 1_048_576,
      nowMs: clock.nowMs,
    },
  });
  const erasureService = new AccountErasureService({
    db,
    kms,
    cacheRepo,
    deriveAccountScopeHash: (userId) => computeAccountScopeHash(userId, "test-region-salt-v1"),
    nowMs: clock.nowMs,
  });
  return { clock, db, redis, storage, kms, singleFlight, cacheRepo, erasureService };
}

async function seedUserWithDek(
  harness: ReturnType<typeof createHarness>,
  userId: string,
  email: string,
): Promise<{ userId: string; accountScopeHash: string; sessionId: string }> {
  const accountScopeHash = computeAccountScopeHash(userId, "test-region-salt-v1");
  const now = new Date(harness.clock.nowMs());
  const sessionId = `sess_${userId}`;

  await harness.db.withTransaction(async (tx) => {
    await tx.createUser({
      userId,
      homeRegion: "Global-Region",
      status: "ACTIVE",
      supportCode: `SUP-${userId.toUpperCase()}`,
      emailHash: sha256Hex(email),
      emailEnc: `enc:${Buffer.from(email, "utf8").toString("base64")}`,
      createdAt: now,
      erasedAt: null,
    });
    await harness.kms.ensureUserDek(userId, accountScopeHash, tx);
    await tx.createSession({
      sessionId,
      userId,
      refreshTokenHash: sha256Hex(`refresh:${userId}`),
      sessionKeyEnc: `enc-session-key-${userId}`,
      revokedAt: null,
      expiresAt: new Date(harness.clock.nowMs() + 3_600_000),
      createdAt: now,
    });
  });

  return { userId, accountScopeHash, sessionId };
}

describe("Task 2.3 — Drizzle DDL, DB transactions, Redis, KMS DEK, Dual-Domain Cache & Erasure", () => {
  it("enforces standalone SQL migrations, admin_limited revocations, and zero cookie/OCR columns", () => {
    const drizzleConfigPath = path.join(SERVER_ROOT, "drizzle.config.ts");
    const initSqlPath = path.join(SERVER_ROOT, "drizzle", "0001_initial_schema.sql");
    const rolesSqlPath = path.join(SERVER_ROOT, "drizzle", "0002_roles_and_grants.sql");

    expect(fs.existsSync(drizzleConfigPath)).toBe(true);
    expect(fs.existsSync(initSqlPath)).toBe(true);
    expect(fs.existsSync(rolesSqlPath)).toBe(true);

    const initSql = fs.readFileSync(initSqlPath, "utf8");
    const rolesSql = fs.readFileSync(rolesSqlPath, "utf8");

    const requiredTables = [
      "users",
      "user_keys",
      "sessions",
      "quota_balances",
      "vendor_usage",
      "quota_ledger",
      "stream_sessions",
      "cache_index",
      "erasure_receipts",
      "audit_subjects",
      "admin_audit_log",
    ];
    for (const tableName of requiredTables) {
      expect(initSql).toMatch(new RegExp(`CREATE TABLE IF NOT EXISTS ${tableName}\\b`, "i"));
    }

    const strippedInitSql = initSql.replace(/--.*$/gm, "");
    expect(strippedInitSql).not.toMatch(/\bcookie\b|\bscreenshot\b|\bocr\b/i);

    expect(rolesSql).toContain("admin_limited");
    expect(rolesSql).toMatch(
      /REVOKE\s+SELECT\s*\(\s*email_enc\s*\)\s+ON\s+users\s+FROM\s+admin_limited/i,
    );
    expect(rolesSql).toMatch(
      /REVOKE\s+(?:ALL|SELECT)\s+ON\s+(?:TABLE\s+)?user_keys\s+FROM\s+admin_limited/i,
    );
    expect(rolesSql).toMatch(
      /REVOKE\s+SELECT\s*\(\s*session_key_enc\s*\)\s+ON\s+sessions\s+FROM\s+admin_limited/i,
    );
    expect(rolesSql).toMatch(
      /REVOKE\s+UPDATE\s*,\s*DELETE[\s\S]*ON\s+(?:TABLE\s+)?admin_audit_log\s+FROM\s+admin_limited/i,
    );
    expect(rolesSql).toContain("trg_admin_audit_log_no_update");
    expect(rolesSql).toContain("trg_admin_audit_log_no_delete");

    expect(Object.keys(schema)).toEqual(
      expect.arrayContaining([
        "users",
        "userKeys",
        "sessions",
        "quotaBalances",
        "vendorUsage",
        "quotaLedger",
        "streamSessions",
        "cacheIndex",
        "erasureReceipts",
        "auditSubjects",
        "adminAuditLog",
      ]),
    );
  });

  it("rolls back failed database transactions atomically and serializes row-locked quota updates", async () => {
    const harness = createHarness();
    const now = new Date(harness.clock.nowMs());

    await expect(
      harness.db.withTransaction(async (tx) => {
        await tx.createUser({
          userId: "u_rollback",
          homeRegion: "CN-Region",
          status: "ACTIVE",
          supportCode: "SUP-ROLLBACK",
          emailHash: sha256Hex("rollback@example.com"),
          emailEnc: "enc:rollback",
          createdAt: now,
          erasedAt: null,
        });
        throw new Error("simulated_tx_failure");
      }),
    ).rejects.toThrow("simulated_tx_failure");

    const missingUser = await harness.db.withTransaction((tx) => tx.findUserById("u_rollback"));
    expect(missingUser).toBeNull();

    await seedUserWithDek(harness, "u_lock", "lock@example.com");
    await harness.db.withTransaction((tx) =>
      tx.upsertQuotaBalance({
        userId: "u_lock",
        billingPeriodKey: "2026-11",
        tier: "PLUS",
        rateVersion: "rate_v1",
        grantedMc: 100_000,
        usedMc: 0,
        adjustmentMc: 0,
        updatedAt: now,
      }),
    );

    await Promise.all(
      Array.from({ length: 5 }, (_, idx) =>
        harness.db.withTransaction(async (tx) => {
          const bal = await tx.lockQuotaBalance("u_lock", "2026-11");
          expect(bal).not.toBeNull();
          if (bal !== null) {
            await tx.updateQuotaBalanceUsage(
              "u_lock",
              "2026-11",
              bal.usedMc + 1_000,
              bal.adjustmentMc,
              new Date(harness.clock.nowMs() + idx),
            );
          }
        }),
      ),
    );

    const finalBal = await harness.db.withTransaction((tx) =>
      tx.lockQuotaBalance("u_lock", "2026-11"),
    );
    expect(finalBal?.usedMc).toBe(5_000);
  });

  it("encrypts PRIVATE artifacts with per-user DEK and blocks cross-account reads with 403 PRIVATE_CACHE_FORBIDDEN", async () => {
    const harness = createHarness();
    const userA = await seedUserWithDek(harness, "user_alpha", "alpha@example.com");
    const userB = await seedUserWithDek(harness, "user_beta", "beta@example.com");

    const secretText = "Confidential private thread commentary for User A only.";
    const secretAudio = new TextEncoder().encode("FAKE_AAC_AUDIO_FRAME_FOR_USER_A_SECRET");

    const textRecord = await harness.cacheRepo.put({
      cacheKey: sha256Hex("priv-text-a"),
      cacheDomain: "PRIVATE",
      artifactKind: "TEXT_TRANSLATION",
      accountScopeHash: userA.accountScopeHash,
      providerId: "deepseek",
      resolvedVoiceId: null,
      audioDurationMs: 0,
      serverTextSha256: sha256Hex(secretText),
      audioSha256: null,
      contentType: "text/plain; charset=utf-8",
      payload: new TextEncoder().encode(secretText),
    });

    const audioRecord = await harness.cacheRepo.put({
      cacheKey: sha256Hex("priv-audio-a"),
      cacheDomain: "PRIVATE",
      artifactKind: "AUDIO_SLICE",
      accountScopeHash: userA.accountScopeHash,
      providerId: "dashscope",
      resolvedVoiceId: "zh-CN-HostA",
      audioDurationMs: 3_250,
      serverTextSha256: sha256Hex(secretText),
      audioSha256: sha256Hex(secretAudio),
      contentType: "audio/mp4",
      payload: secretAudio,
    });

    const rawTextStored = await harness.storage.getObject(
      "pcr-private-bucket",
      textRecord.objectKey,
    );
    const rawAudioStored = await harness.storage.getObject(
      "pcr-private-bucket",
      audioRecord.objectKey,
    );
    expect(rawTextStored).not.toBeNull();
    expect(rawAudioStored).not.toBeNull();

    if (rawTextStored && rawAudioStored) {
      expect(Buffer.from(rawTextStored.body).toString("utf8")).not.toContain("Confidential");
      expect(Buffer.from(rawTextStored.body.subarray(0, 2)).toString("ascii")).toBe("v1");
      expect(Buffer.from(rawAudioStored.body).toString("utf8")).not.toContain("FAKE_AAC_AUDIO");
    }

    const readTextA = await harness.cacheRepo.get({
      cacheKey: textRecord.cacheKey,
      requesterAccountScopeHash: userA.accountScopeHash,
    });
    expect(readTextA).not.toBeNull();
    expect(Buffer.from(readTextA?.payload ?? []).toString("utf8")).toBe(secretText);

    const readAudioA = await harness.cacheRepo.get({
      cacheKey: audioRecord.cacheKey,
      requesterAccountScopeHash: userA.accountScopeHash,
    });
    expect(readAudioA).not.toBeNull();
    expect(Buffer.from(readAudioA?.payload ?? [])).toEqual(Buffer.from(secretAudio));

    let capturedError: unknown = null;
    try {
      await harness.cacheRepo.get({
        cacheKey: textRecord.cacheKey,
        requesterAccountScopeHash: userB.accountScopeHash,
      });
    } catch (err) {
      capturedError = err;
    }
    expect(capturedError).toBeInstanceOf(PrivateCacheForbiddenError);
    if (capturedError instanceof PrivateCacheForbiddenError) {
      expect(capturedError.statusCode).toBe(403);
      expect(capturedError.errorCode).toBe("PRIVATE_CACHE_FORBIDDEN");
    }

    await expect(
      harness.cacheRepo.get({
        cacheKey: audioRecord.cacheKey,
        requesterAccountScopeHash: null,
      }),
    ).rejects.toMatchObject({
      statusCode: 403,
      errorCode: "PRIVATE_CACHE_FORBIDDEN",
    });
  });

  it("performs cryptographic account erasure: revokes sessions (401), destroys DEK, wipes private cache, unlinks audit_subjects, preserves append-only audit log", async () => {
    const harness = createHarness();
    const userEmail = "erase-target@example.com";
    const userA = await seedUserWithDek(harness, "user_erasure", userEmail);
    const subjectRef = `sub_${sha256Hex(`audit:${userA.userId}`).slice(0, 24)}`;
    const now = new Date(harness.clock.nowMs());

    await harness.db.withTransaction(async (tx) => {
      await tx.upsertStreamSession({
        ephemeralTaskId: "tsk_erase_001",
        accountScopeHash: userA.accountScopeHash,
        postId: "post_private_99",
        effectiveCacheDomain: "PRIVATE",
        controllerEpoch: 1,
        demandRevision: 2,
        cloudSynthesisTerminal: false,
        handoverPayloadJson: null,
        lastEmittedSeq: 3,
        expiresAt: new Date(harness.clock.nowMs() + 600_000),
        updatedAt: now,
      });
      await tx.upsertAuditSubject({
        subjectRef,
        userId: userA.userId,
        createdAt: now,
      });
      await tx.appendAdminAuditLog({
        auditId: "aud_001",
        adminId: "admin_ops_1",
        activeRole: "ops",
        action: "QUOTA_COMPENSATION",
        targetType: "ACCOUNT",
        subjectRef,
        reason: "Ticket #1024 outage credit",
        beforeJson: JSON.stringify({ remaining_mc: 1000 }),
        afterJson: JSON.stringify({ remaining_mc: 5000 }),
        traceId: "trace_audit_001",
        createdAt: now,
      });
    });

    const privatePayload = new TextEncoder().encode("Sensitive personal post transcript.");
    const cachedRecord = await harness.cacheRepo.put({
      cacheKey: sha256Hex("erase-priv-1"),
      cacheDomain: "PRIVATE",
      artifactKind: "DIRECTOR_SCRIPT",
      accountScopeHash: userA.accountScopeHash,
      providerId: "deepseek",
      resolvedVoiceId: null,
      audioDurationMs: 0,
      serverTextSha256: sha256Hex(privatePayload),
      audioSha256: null,
      contentType: "application/json",
      payload: privatePayload,
    });

    const savedCiphertextObj = await harness.storage.getObject(
      "pcr-private-bucket",
      cachedRecord.objectKey,
    );
    expect(savedCiphertextObj).not.toBeNull();
    const savedCiphertext = savedCiphertextObj?.body ?? new Uint8Array();

    const activeBefore = await verifyActiveSession(
      harness.db,
      userA.sessionId,
      harness.clock.nowMs(),
    );
    expect(activeBefore.userId).toBe(userA.userId);

    const receipt = await harness.erasureService.eraseAccount({
      userId: userA.userId,
      regionCode: "Global-Region",
    });

    expect(receipt.status).toBe("COMPLETED");
    expect(receipt.destroyedDek).toBe(true);
    expect(receipt.revokedSessions).toBe(1);
    expect(receipt.deletedPrivateObjects).toBeGreaterThanOrEqual(1);
    expect(receipt.accountScopeHash).toBe(userA.accountScopeHash);

    const receiptJson = JSON.stringify(receipt);
    expect(receiptJson).not.toContain(userEmail);
    expect(receiptJson).not.toContain(userA.userId);
    expect(receiptJson).not.toContain("Sensitive personal post");

    let sessionErr: unknown = null;
    try {
      await verifyActiveSession(harness.db, userA.sessionId, harness.clock.nowMs());
    } catch (err) {
      sessionErr = err;
    }
    expect(sessionErr).toBeInstanceOf(SessionAuthError);
    if (sessionErr instanceof SessionAuthError) {
      expect(sessionErr.statusCode).toBe(401);
      expect(sessionErr.errorCode).toBe("AUTH_REVOKED");
    }

    await expect(
      harness.kms.decryptForUser(userA.userId, savedCiphertext, userA.accountScopeHash),
    ).rejects.toMatchObject({
      errorCode: "DEK_NOT_FOUND_OR_DESTROYED",
    });

    let scopeDecryptErr: unknown = null;
    try {
      await harness.kms.decryptForAccountScope(
        userA.accountScopeHash,
        savedCiphertext,
        userA.accountScopeHash,
      );
    } catch (err) {
      scopeDecryptErr = err;
    }
    expect(scopeDecryptErr).toBeInstanceOf(DekNotFoundError);

    const afterState = await harness.db.withTransaction(async (tx) => {
      const user = await tx.findUserById(userA.userId);
      const userKey = await tx.findUserKeyByUserId(userA.userId);
      const streamSession = await tx.findStreamSession("tsk_erase_001");
      const cacheIndexRow = await tx.findCacheIndexByKey(cachedRecord.cacheKey);
      const auditSubject = await tx.findAuditSubjectByUserId(userA.userId);
      const auditLogs = await tx.listAdminAuditLogsBySubjectRef(subjectRef);
      const storedReceipt = await tx.findErasureReceiptById(receipt.receiptId);
      return {
        user,
        userKey,
        streamSession,
        cacheIndexRow,
        auditSubject,
        auditLogs,
        storedReceipt,
      };
    });

    expect(afterState.user?.status).toBe("ERASED");
    expect(afterState.user?.emailEnc).toBeNull();
    expect(afterState.userKey).toBeNull();
    expect(afterState.streamSession).toBeNull();
    expect(afterState.cacheIndexRow).toBeNull();
    expect(afterState.auditSubject).toBeNull();
    expect(afterState.auditLogs).toHaveLength(1);
    expect(afterState.auditLogs[0]?.auditId).toBe("aud_001");
    expect(afterState.storedReceipt?.receiptId).toBe(receipt.receiptId);

    const remainingPrivateKeys = await harness.storage.listKeysByPrefix(
      "pcr-private-bucket",
      `private/${userA.accountScopeHash}/`,
    );
    expect(remainingPrivateKeys).toEqual([]);
  });

  it("coalesces 10 concurrent cold PUBLIC getOrCompute requests via SingleFlight (1 upstream call)", async () => {
    const harness = createHarness();
    const cacheKey = sha256Hex("public-hot-post-audio");
    const generatedAudio = new TextEncoder().encode("SYNTHESIZED_PUBLIC_AUDIO_BYTES_V1");
    let upstreamInvocations = 0;

    const runCompute = async () => {
      upstreamInvocations += 1;
      await new Promise((resolve) => setTimeout(resolve, 25));
      return {
        providerId: "dashscope",
        resolvedVoiceId: "zh-CN-HostMain",
        audioDurationMs: 4_200,
        serverTextSha256: sha256Hex("Public post intro"),
        audioSha256: sha256Hex(generatedAudio),
        contentType: "audio/mp4",
        payload: generatedAudio,
      };
    };

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        harness.cacheRepo.getOrCompute(
          {
            cacheKey,
            cacheDomain: "PUBLIC",
            artifactKind: "AUDIO_SLICE",
            requesterAccountScopeHash: null,
          },
          runCompute,
        ),
      ),
    );

    expect(upstreamInvocations).toBe(1);
    expect(results).toHaveLength(10);
    for (const res of results) {
      expect(Buffer.from(res.payload)).toEqual(Buffer.from(generatedAudio));
    }

    // Verify distributed Redis lock coalescing across two distinct repo instances
    const peerSingleFlight = new SingleFlightCoordinator({
      redis: harness.redis,
      lockTtlMs: 5_000,
      pollIntervalMs: 5,
      waitTimeoutMs: 2_000,
    });
    const peerRepo = new DualDomainCacheRepository({
      db: harness.db,
      storage: harness.storage,
      kms: harness.kms,
      singleFlight: peerSingleFlight,
      config: {
        publicBucket: "pcr-public-bucket",
        privateBucket: "pcr-private-bucket",
        pubTtlHours: 24,
        privTtlHours: 12,
        pubMaxBytes: 1_048_576,
        privMaxBytes: 1_048_576,
        nowMs: harness.clock.nowMs,
      },
    });

    const distributedKey = sha256Hex("public-distributed-key");
    const distributedBytes = new TextEncoder().encode("DISTRIBUTED_SINGLE_FLIGHT_PAYLOAD");
    let distributedInvocations = 0;
    const distributedCompute = async () => {
      distributedInvocations += 1;
      await new Promise((resolve) => setTimeout(resolve, 30));
      return {
        providerId: "deepseek",
        resolvedVoiceId: null,
        audioDurationMs: 0,
        serverTextSha256: sha256Hex(distributedBytes),
        audioSha256: null,
        contentType: "application/json",
        payload: distributedBytes,
      };
    };

    const [firstNode, secondNode] = await Promise.all([
      harness.cacheRepo.getOrCompute(
        {
          cacheKey: distributedKey,
          cacheDomain: "PUBLIC",
          artifactKind: "DIRECTOR_SCRIPT",
          requesterAccountScopeHash: null,
        },
        distributedCompute,
      ),
      peerRepo.getOrCompute(
        {
          cacheKey: distributedKey,
          cacheDomain: "PUBLIC",
          artifactKind: "DIRECTOR_SCRIPT",
          requesterAccountScopeHash: null,
        },
        distributedCompute,
      ),
    ]);

    expect(distributedInvocations).toBe(1);
    expect(Buffer.from(firstNode.payload)).toEqual(Buffer.from(distributedBytes));
    expect(Buffer.from(secondNode.payload)).toEqual(Buffer.from(distributedBytes));
  });

  it("enforces TTL expiry (pubTtlHours, privTtlHours) and capacity LRU eviction (pubMaxBytes, privMaxBytes)", async () => {
    const harness = createHarness({
      pubTtlHours: 2,
      privTtlHours: 1,
      pubMaxBytes: 100,
      privMaxBytes: 160,
    });
    const userA = await seedUserWithDek(harness, "user_lru_a", "lru-a@example.com");
    const userB = await seedUserWithDek(harness, "user_lru_b", "lru-b@example.com");

    const payload45 = new Uint8Array(45).fill(0x41);
    await harness.cacheRepo.put({
      cacheKey: sha256Hex("pub-a"),
      cacheDomain: "PUBLIC",
      artifactKind: "TEXT_TRANSLATION",
      accountScopeHash: null,
      providerId: "deepseek",
      resolvedVoiceId: null,
      audioDurationMs: 0,
      serverTextSha256: sha256Hex("pub-a"),
      audioSha256: null,
      contentType: "text/plain",
      payload: payload45,
    });

    harness.clock.advanceMs(1_000);
    await harness.cacheRepo.put({
      cacheKey: sha256Hex("pub-b"),
      cacheDomain: "PUBLIC",
      artifactKind: "TEXT_TRANSLATION",
      accountScopeHash: null,
      providerId: "deepseek",
      resolvedVoiceId: null,
      audioDurationMs: 0,
      serverTextSha256: sha256Hex("pub-b"),
      audioSha256: null,
      contentType: "text/plain",
      payload: payload45,
    });

    // Touch pub-a so pub-b becomes the least recently used item
    harness.clock.advanceMs(1_000);
    const hitA = await harness.cacheRepo.get({
      cacheKey: sha256Hex("pub-a"),
      requesterAccountScopeHash: null,
    });
    expect(hitA).not.toBeNull();

    // Write pub-c (45 bytes -> total 135 > 100) => pub-b must be evicted
    harness.clock.advanceMs(1_000);
    await harness.cacheRepo.put({
      cacheKey: sha256Hex("pub-c"),
      cacheDomain: "PUBLIC",
      artifactKind: "TEXT_TRANSLATION",
      accountScopeHash: null,
      providerId: "deepseek",
      resolvedVoiceId: null,
      audioDurationMs: 0,
      serverTextSha256: sha256Hex("pub-c"),
      audioSha256: null,
      contentType: "text/plain",
      payload: payload45,
    });

    expect(
      await harness.cacheRepo.get({
        cacheKey: sha256Hex("pub-b"),
        requesterAccountScopeHash: null,
      }),
    ).toBeNull();
    expect(
      await harness.cacheRepo.get({
        cacheKey: sha256Hex("pub-a"),
        requesterAccountScopeHash: null,
      }),
    ).not.toBeNull();
    expect(
      await harness.cacheRepo.get({
        cacheKey: sha256Hex("pub-c"),
        requesterAccountScopeHash: null,
      }),
    ).not.toBeNull();

    // Private per-account LRU: encrypted overhead is 30 bytes (v1 + 12 IV + 16 tag), so 40-byte payload => 70 stored bytes
    const priv40 = new Uint8Array(40).fill(0x42);
    await harness.cacheRepo.put({
      cacheKey: sha256Hex("priv-a-1"),
      cacheDomain: "PRIVATE",
      artifactKind: "TEXT_TRANSLATION",
      accountScopeHash: userA.accountScopeHash,
      providerId: "deepseek",
      resolvedVoiceId: null,
      audioDurationMs: 0,
      serverTextSha256: sha256Hex("priv-a-1"),
      audioSha256: null,
      contentType: "text/plain",
      payload: priv40,
    });
    harness.clock.advanceMs(1_000);
    await harness.cacheRepo.put({
      cacheKey: sha256Hex("priv-b-1"),
      cacheDomain: "PRIVATE",
      artifactKind: "TEXT_TRANSLATION",
      accountScopeHash: userB.accountScopeHash,
      providerId: "deepseek",
      resolvedVoiceId: null,
      audioDurationMs: 0,
      serverTextSha256: sha256Hex("priv-b-1"),
      audioSha256: null,
      contentType: "text/plain",
      payload: priv40,
    });
    harness.clock.advanceMs(1_000);
    await harness.cacheRepo.put({
      cacheKey: sha256Hex("priv-a-2"),
      cacheDomain: "PRIVATE",
      artifactKind: "TEXT_TRANSLATION",
      accountScopeHash: userA.accountScopeHash,
      providerId: "deepseek",
      resolvedVoiceId: null,
      audioDurationMs: 0,
      serverTextSha256: sha256Hex("priv-a-2"),
      audioSha256: null,
      contentType: "text/plain",
      payload: priv40,
    });
    harness.clock.advanceMs(1_000);
    // 3rd private entry for User A (210 > 160) evicts priv-a-1 only; User B remains untouched
    await harness.cacheRepo.put({
      cacheKey: sha256Hex("priv-a-3"),
      cacheDomain: "PRIVATE",
      artifactKind: "TEXT_TRANSLATION",
      accountScopeHash: userA.accountScopeHash,
      providerId: "deepseek",
      resolvedVoiceId: null,
      audioDurationMs: 0,
      serverTextSha256: sha256Hex("priv-a-3"),
      audioSha256: null,
      contentType: "text/plain",
      payload: priv40,
    });

    expect(
      await harness.cacheRepo.get({
        cacheKey: sha256Hex("priv-a-1"),
        requesterAccountScopeHash: userA.accountScopeHash,
      }),
    ).toBeNull();
    expect(
      await harness.cacheRepo.get({
        cacheKey: sha256Hex("priv-a-3"),
        requesterAccountScopeHash: userA.accountScopeHash,
      }),
    ).not.toBeNull();
    expect(
      await harness.cacheRepo.get({
        cacheKey: sha256Hex("priv-b-1"),
        requesterAccountScopeHash: userB.accountScopeHash,
      }),
    ).not.toBeNull();

    // Advance past privTtlHours (1h) but below pubTtlHours (2h)
    harness.clock.advanceMs(61 * 60 * 1_000);
    expect(
      await harness.cacheRepo.get({
        cacheKey: sha256Hex("priv-a-3"),
        requesterAccountScopeHash: userA.accountScopeHash,
      }),
    ).toBeNull();
    expect(
      await harness.cacheRepo.get({
        cacheKey: sha256Hex("pub-c"),
        requesterAccountScopeHash: null,
      }),
    ).not.toBeNull();

    // Advance past pubTtlHours (2h)
    harness.clock.advanceMs(65 * 60 * 1_000);
    expect(
      await harness.cacheRepo.get({
        cacheKey: sha256Hex("pub-c"),
        requesterAccountScopeHash: null,
      }),
    ).toBeNull();
  });

  it("enforces Redis replay nonce uniqueness, daily FUP counter limits, and token bucket refills", async () => {
    const clock = createTestClock(Date.UTC(2026, 10, 26, 23, 59, 0));
    const redis = new InMemoryRedisAdapter({ nowMs: clock.nowMs });

    const nonceStore = new ReplayNonceStore(redis);
    expect(await nonceStore.consumeOnce("bff:stream", "nonce-001", 30_000)).toBe(true);
    expect(await nonceStore.consumeOnce("bff:stream", "nonce-001", 30_000)).toBe(false);
    await expect(
      nonceStore.assertFreshNonce("bff:stream", "nonce-001", 30_000),
    ).rejects.toBeInstanceOf(ReplayNonceRejectedError);

    clock.advanceMs(31_000);
    expect(await nonceStore.consumeOnce("bff:stream", "nonce-001", 30_000)).toBe(true);

    const fupLimiter = new DailyFupLimiter(redis, clock.nowMs);
    const scopeHash = computeAccountScopeHash("user_fup", "salt");
    const first = await fupLimiter.consumeDailyCall(scopeHash, 2);
    expect(first.allowed).toBe(true);
    expect(first.key).toBe(`rl:daily:${scopeHash}:20261126`);

    const second = await fupLimiter.consumeDailyCall(scopeHash, 2);
    expect(second.allowed).toBe(true);

    await expect(fupLimiter.assertWithinDailyFup(scopeHash, 2)).rejects.toBeInstanceOf(
      DailyFupExceededError,
    );

    // Roll across UTC midnight -> new daily bucket resets cleanly
    clock.advanceMs(90_000);
    const nextDay = await fupLimiter.consumeDailyCall(scopeHash, 2);
    expect(nextDay.allowed).toBe(true);
    expect(nextDay.key).toBe(`rl:daily:${scopeHash}:20261127`);

    const bucket = new TokenBucketRateLimiter(redis, {
      namespace: "stream",
      capacity: 2,
      refillPerSec: 1,
      ttlMs: 60_000,
      nowMs: clock.nowMs,
    });
    expect((await bucket.consume(scopeHash)).allowed).toBe(true);
    expect((await bucket.consume(scopeHash)).allowed).toBe(true);
    const throttled = await bucket.consume(scopeHash);
    expect(throttled.allowed).toBe(false);
    expect(throttled.retryAfterMs).toBeGreaterThan(0);

    clock.advanceMs(1_500);
    expect((await bucket.consume(scopeHash)).allowed).toBe(true);
  });

  it("supports KMS master key versioning, rejects tampered ciphertext, expires DEK cache TTL, and protects presigned URLs", async () => {
    const clock = createTestClock();
    const db = new InMemoryServerDatabase();
    const keyV1 = crypto.randomBytes(32);
    const keyV2 = crypto.randomBytes(32);

    const wrapperV1 = new LocalAesMasterKeyWrapper({
      activeKmsKeyId: "kms-v1",
      masterKeysById: new Map([["kms-v1", keyV1]]),
    });
    const kmsV1 = new EnvelopeEncryptionService({
      db,
      kms: wrapperV1,
      dekCacheTtlMs: 10_000,
      nowMs: clock.nowMs,
    });
    const scopeHash = computeAccountScopeHash("u_kms_rot", "salt-rot");
    await db.withTransaction((tx) =>
      tx.createUser({
        userId: "u_kms_rot",
        homeRegion: "CN-Region",
        status: "ACTIVE",
        supportCode: "SUP-ROT",
        emailHash: sha256Hex("rot@example.com"),
        emailEnc: "enc:rot",
        createdAt: new Date(clock.nowMs()),
        erasedAt: null,
      }),
    );
    await kmsV1.ensureUserDek("u_kms_rot", scopeHash);

    const secret = new TextEncoder().encode("versioned-kms-payload");
    const ciphertext = await kmsV1.encryptForUser("u_kms_rot", secret, scopeHash);

    // Rotated wrapper with active kms-v2 still unwraps DEKs wrapped under kms-v1
    const wrapperV2 = new LocalAesMasterKeyWrapper({
      activeKmsKeyId: "kms-v2",
      masterKeysById: new Map([
        ["kms-v1", keyV1],
        ["kms-v2", keyV2],
      ]),
    });
    const kmsV2 = new EnvelopeEncryptionService({
      db,
      kms: wrapperV2,
      dekCacheTtlMs: 10_000,
      nowMs: clock.nowMs,
    });
    const decrypted = await kmsV2.decryptForUser("u_kms_rot", ciphertext, scopeHash);
    expect(Buffer.from(decrypted)).toEqual(Buffer.from(secret));

    // Tampering with ciphertext fails GCM authentication
    const tampered = Uint8Array.from(ciphertext);
    const lastIdx = tampered.byteLength - 1;
    tampered[lastIdx] = (tampered[lastIdx] ?? 0) ^ 0xff;
    await expect(kmsV2.decryptForUser("u_kms_rot", tampered, scopeHash)).rejects.toBeInstanceOf(
      KmsCryptoError,
    );

    // Delete user_keys out-of-band; after dekCacheTtlMs expires, decryption fails with DEK_NOT_FOUND_OR_DESTROYED
    await db.withTransaction((tx) => tx.deleteUserKeyByUserId("u_kms_rot"));
    clock.advanceMs(11_000);
    await expect(kmsV2.decryptForUser("u_kms_rot", ciphertext, scopeHash)).rejects.toBeInstanceOf(
      DekNotFoundError,
    );

    // Presigned URL enforces private ownership and SingleFlight recovers cleanly after leader error
    const harness = createHarness({ pubTtlHours: 1, privTtlHours: 1 });
    const userA = await seedUserWithDek(harness, "u_presign_a", "pa@example.com");
    const userB = await seedUserWithDek(harness, "u_presign_b", "pb@example.com");
    const privAudio = await harness.cacheRepo.put({
      cacheKey: sha256Hex("presign-audio"),
      cacheDomain: "PRIVATE",
      artifactKind: "AUDIO_SLICE",
      accountScopeHash: userA.accountScopeHash,
      providerId: "dashscope",
      resolvedVoiceId: "zh-CN-HostA",
      audioDurationMs: 1_500,
      serverTextSha256: sha256Hex("presign"),
      audioSha256: sha256Hex("bytes"),
      contentType: "audio/mp4",
      payload: new TextEncoder().encode("bytes"),
    });

    const urlA = await harness.cacheRepo.getPresignedObjectUrl(
      privAudio,
      userA.accountScopeHash,
      120,
    );
    expect(urlA).toContain("expires_in_sec=120");
    await expect(
      harness.cacheRepo.getPresignedObjectUrl(privAudio, userB.accountScopeHash, 120),
    ).rejects.toBeInstanceOf(PrivateCacheForbiddenError);

    // SingleFlight leader failure releases lock so subsequent call succeeds
    const failKey = sha256Hex("sf-fail-then-recover");
    await expect(
      harness.cacheRepo.getOrCompute(
        {
          cacheKey: failKey,
          cacheDomain: "PUBLIC",
          artifactKind: "TEXT_TRANSLATION",
          requesterAccountScopeHash: null,
        },
        async () => {
          throw new Error("transient_upstream_error");
        },
      ),
    ).rejects.toThrow("transient_upstream_error");

    const recovered = await harness.cacheRepo.getOrCompute(
      {
        cacheKey: failKey,
        cacheDomain: "PUBLIC",
        artifactKind: "TEXT_TRANSLATION",
        requesterAccountScopeHash: null,
      },
      async () => ({
        providerId: "deepseek",
        resolvedVoiceId: null,
        audioDurationMs: 0,
        serverTextSha256: sha256Hex("recovered"),
        audioSha256: null,
        contentType: "text/plain",
        payload: new TextEncoder().encode("recovered"),
      }),
    );
    expect(Buffer.from(recovered.payload).toString("utf8")).toBe("recovered");

    harness.clock.advanceMs(2 * 3_600_000);
    const evictedCount = await harness.cacheRepo.evictExpired();
    expect(evictedCount).toBe(2);
  });

  it("[P0-1] preserves first DEK under concurrent ensureUserDek and prevents rolled-back tx cache pollution", async () => {
    const harness = createHarness();
    const now = new Date(harness.clock.nowMs());
    const rolledBackUserId = "u_dek_rollback";
    const rolledBackScope = computeAccountScopeHash(rolledBackUserId, "test-region-salt-v1");

    await expect(
      harness.db.withTransaction(async (tx) => {
        await tx.createUser({
          userId: rolledBackUserId,
          homeRegion: "Global-Region",
          status: "ACTIVE",
          supportCode: "SUP-DEK-RB",
          emailHash: sha256Hex("dek-rb@example.com"),
          emailEnc: "enc:dek-rb",
          createdAt: now,
          erasedAt: null,
        });
        await harness.kms.ensureUserDek(rolledBackUserId, rolledBackScope, tx);
        throw new Error("abort_before_commit");
      }),
    ).rejects.toThrow("abort_before_commit");

    // Rolled-back tx MUST NOT have populated DEK cache
    await expect(
      harness.kms.encryptForUser(rolledBackUserId, new TextEncoder().encode("probe")),
    ).rejects.toBeInstanceOf(DekNotFoundError);
    await expect(
      harness.kms.encryptForAccountScope(rolledBackScope, new TextEncoder().encode("probe")),
    ).rejects.toBeInstanceOf(DekNotFoundError);

    // Concurrent ensureUserDek and insertUserKeyIfAbsent MUST preserve the first DEK
    const raceUserId = "u_dek_race";
    const raceScope = computeAccountScopeHash(raceUserId, "test-region-salt-v1");
    await harness.db.withTransaction((tx) =>
      tx.createUser({
        userId: raceUserId,
        homeRegion: "CN-Region",
        status: "ACTIVE",
        supportCode: "SUP-DEK-RACE",
        emailHash: sha256Hex("dek-race@example.com"),
        emailEnc: "enc:dek-race",
        createdAt: now,
        erasedAt: null,
      }),
    );

    const results = await Promise.all(
      Array.from({ length: 8 }, () => harness.kms.ensureUserDek(raceUserId, raceScope)),
    );
    const firstWrapped = results[0]?.wrappedDekB64;
    expect(firstWrapped).toBeTruthy();
    for (const row of results) {
      expect(row.wrappedDekB64).toBe(firstWrapped);
    }

    const attemptedOverwrite = await harness.db.withTransaction((tx) =>
      tx.insertUserKeyIfAbsent({
        userId: raceUserId,
        accountScopeHash: raceScope,
        wrappedDekB64: "OVERWRITE_ATTEMPT_B64",
        kmsKeyId: "kms-local-v1",
        keyVersion: 2,
        createdAt: now,
      }),
    );
    expect(attemptedOverwrite.wrappedDekB64).toBe(firstWrapped);
  });

  it("[P0-2] handles idempotent eraseAccount retries, S3 partial delete errors -> PARTIAL_RETRY_PENDING -> COMPLETED, and rejects SUSPENDED/missing sessions", async () => {
    const baseHarness = createHarness();
    const suspendedUser = await seedUserWithDek(
      baseHarness,
      "u_suspended",
      "suspended@example.com",
    );
    const now = new Date(baseHarness.clock.nowMs());

    // Create a SUSPENDED user directly and verify session check rejects with 401 AUTH_REVOKED
    await baseHarness.db.withTransaction(async (tx) => {
      await tx.createUser({
        userId: "u_real_suspended",
        homeRegion: "Global-Region",
        status: "SUSPENDED",
        supportCode: "SUP-SUSPENDED",
        emailHash: sha256Hex("real-susp@example.com"),
        emailEnc: "enc:susp",
        createdAt: now,
        erasedAt: null,
      });
      await tx.createSession({
        sessionId: "sess_suspended",
        userId: "u_real_suspended",
        refreshTokenHash: sha256Hex("ref-susp"),
        sessionKeyEnc: "enc-key-susp",
        revokedAt: null,
        expiresAt: new Date(baseHarness.clock.nowMs() + 3_600_000),
        createdAt: now,
      });
      await tx.createSession({
        sessionId: "sess_orphan_user",
        userId: "u_ghost_missing",
        refreshTokenHash: sha256Hex("ref-ghost"),
        sessionKeyEnc: "enc-key-ghost",
        revokedAt: null,
        expiresAt: new Date(baseHarness.clock.nowMs() + 3_600_000),
        createdAt: now,
      });
    });

    await expect(
      verifyActiveSession(baseHarness.db, "sess_suspended", baseHarness.clock.nowMs()),
    ).rejects.toMatchObject({ statusCode: 401, errorCode: "AUTH_REVOKED" });
    await expect(
      verifyActiveSession(baseHarness.db, "sess_orphan_user", baseHarness.clock.nowMs()),
    ).rejects.toMatchObject({ statusCode: 401, errorCode: "AUTH_UNAUTHENTICATED" });
    expect(
      (
        await verifyActiveSession(
          baseHarness.db,
          suspendedUser.sessionId,
          baseHarness.clock.nowMs(),
        )
      ).userId,
    ).toBe(suspendedUser.userId);

    // Verify S3CompatibleObjectStorage.deleteObjects throws when S3 reports response.Errors
    const mockS3Client = {
      send: async () => ({
        Deleted: [],
        Errors: [{ Key: "private/scope/obj1", Code: "AccessDenied", Message: "denied" }],
      }),
    };
    const s3Adapter = new S3CompatibleObjectStorage(
      mockS3Client as unknown as ConstructorParameters<typeof S3CompatibleObjectStorage>[0],
    );
    await expect(
      s3Adapter.deleteObjects("pcr-private-bucket", ["private/scope/obj1"]),
    ).rejects.toThrow("private/scope/obj1");

    // Fault-injecting object storage: first deleteObjects fails, subsequent succeed
    let remainingDeleteFailures = 1;
    const innerStorage = new InMemoryObjectStorage();
    const flakyStorage: ObjectStoragePort = {
      putObject: (input) => innerStorage.putObject(input),
      getObject: (bucket, key) => innerStorage.getObject(bucket, key),
      deleteObject: (bucket, key) => innerStorage.deleteObject(bucket, key),
      listKeysByPrefix: (bucket, prefix) => innerStorage.listKeysByPrefix(bucket, prefix),
      getPresignedGetUrl: (bucket, key, ttlSec) =>
        innerStorage.getPresignedGetUrl(bucket, key, ttlSec),
      deleteObjects: async (bucket, keys) => {
        if (remainingDeleteFailures > 0) {
          remainingDeleteFailures -= 1;
          throw new Error("S3_DELETE_OBJECTS_PARTIAL_FAILURE: simulated_partial_error");
        }
        return innerStorage.deleteObjects(bucket, keys);
      },
    };

    const clock = createTestClock();
    const db = new InMemoryServerDatabase();
    const redis = new InMemoryRedisAdapter({ nowMs: clock.nowMs });
    const kms = new EnvelopeEncryptionService({
      db,
      kms: new LocalAesMasterKeyWrapper({
        activeKmsKeyId: "kms-v1",
        masterKeysById: new Map([["kms-v1", crypto.randomBytes(32)]]),
      }),
      dekCacheTtlMs: 60_000,
      nowMs: clock.nowMs,
    });
    const cacheRepo = new DualDomainCacheRepository({
      db,
      storage: flakyStorage,
      kms,
      singleFlight: new SingleFlightCoordinator({ redis, lockTtlMs: 5_000 }),
      config: {
        publicBucket: "pcr-public-bucket",
        privateBucket: "pcr-private-bucket",
        pubTtlHours: 24,
        privTtlHours: 12,
        pubMaxBytes: 1_048_576,
        privMaxBytes: 1_048_576,
        nowMs: clock.nowMs,
      },
    });
    const erasureService = new AccountErasureService({
      db,
      kms,
      cacheRepo,
      deriveAccountScopeHash: (uid) => computeAccountScopeHash(uid, "retry-salt-v1"),
      nowMs: clock.nowMs,
    });

    const userId = "u_retry_erase";
    const scopeHash = computeAccountScopeHash(userId, "retry-salt-v1");
    await db.withTransaction(async (tx) => {
      await tx.createUser({
        userId,
        homeRegion: "Global-Region",
        status: "ACTIVE",
        supportCode: "SUP-RETRY",
        emailHash: sha256Hex("retry@example.com"),
        emailEnc: "enc:retry",
        createdAt: new Date(clock.nowMs()),
        erasedAt: null,
      });
      await kms.ensureUserDek(userId, scopeHash, tx);
      await tx.createSession({
        sessionId: "sess_retry",
        userId,
        refreshTokenHash: sha256Hex("ref-retry"),
        sessionKeyEnc: "enc-key-retry",
        revokedAt: null,
        expiresAt: new Date(clock.nowMs() + 3_600_000),
        createdAt: new Date(clock.nowMs()),
      });
    });

    await cacheRepo.put({
      cacheKey: sha256Hex("retry-priv-item"),
      cacheDomain: "PRIVATE",
      artifactKind: "TEXT_TRANSLATION",
      accountScopeHash: scopeHash,
      providerId: "deepseek",
      resolvedVoiceId: null,
      audioDurationMs: 0,
      serverTextSha256: sha256Hex("retry-priv"),
      audioSha256: null,
      contentType: "text/plain",
      payload: new TextEncoder().encode("retry private payload"),
    });

    // Attempt 1: S3 failure triggers PARTIAL_RETRY_PENDING while DEK is already destroyed
    const pendingReceipt = await erasureService.eraseAccount({
      userId,
      regionCode: "Global-Region",
    });
    expect(pendingReceipt.status).toBe("PARTIAL_RETRY_PENDING");
    expect(pendingReceipt.destroyedDek).toBe(true);
    expect(pendingReceipt.revokedSessions).toBe(1);

    const erasedAtAfterAttempt1 = (await db.withTransaction((tx) => tx.findUserById(userId)))
      ?.erasedAt;
    expect(erasedAtAfterAttempt1).not.toBeNull();

    // Attempt 2: Retry succeeds -> transitions to COMPLETED without altering erasedAt
    clock.advanceMs(300_000);
    const completedReceipt = await erasureService.eraseAccount({
      userId,
      regionCode: "Global-Region",
    });
    expect(completedReceipt.status).toBe("COMPLETED");
    expect(completedReceipt.destroyedDek).toBe(true);
    expect(completedReceipt.deletedPrivateObjects).toBeGreaterThanOrEqual(1);
    const erasedAtAfterAttempt2 = (await db.withTransaction((tx) => tx.findUserById(userId)))
      ?.erasedAt;
    expect(erasedAtAfterAttempt2?.getTime()).toBe(erasedAtAfterAttempt1?.getTime());

    // Attempt 3: Idempotent retry returns existing COMPLETED receipt without creating duplicates
    clock.advanceMs(300_000);
    const idempotentReceipt = await erasureService.eraseAccount({
      userId,
      regionCode: "Global-Region",
    });
    expect(idempotentReceipt.receiptId).toBe(completedReceipt.receiptId);
    expect(idempotentReceipt.status).toBe("COMPLETED");
    const allReceipts = await db.withTransaction((tx) =>
      tx.listErasureReceiptsByAccountScopeHash(scopeHash),
    );
    expect(allReceipts).toHaveLength(1);
  });

  it("[P0-3] blocks cross-account/cross-domain put() overwrites and enforces cacheDomain parity on get()", async () => {
    const harness = createHarness();
    const userA = await seedUserWithDek(harness, "u_own_a", "own-a@example.com");
    const userB = await seedUserWithDek(harness, "u_own_b", "own-b@example.com");

    const privKey = sha256Hex("ownership-priv-key");
    const originalPayload = new TextEncoder().encode("USER_A_ORIGINAL_PRIVATE");
    await harness.cacheRepo.put({
      cacheKey: privKey,
      cacheDomain: "PRIVATE",
      artifactKind: "TEXT_TRANSLATION",
      accountScopeHash: userA.accountScopeHash,
      providerId: "deepseek",
      resolvedVoiceId: null,
      audioDurationMs: 0,
      serverTextSha256: sha256Hex(originalPayload),
      audioSha256: null,
      contentType: "text/plain",
      payload: originalPayload,
    });

    // User B cannot overwrite User A's PRIVATE key
    await expect(
      harness.cacheRepo.put({
        cacheKey: privKey,
        cacheDomain: "PRIVATE",
        artifactKind: "TEXT_TRANSLATION",
        accountScopeHash: userB.accountScopeHash,
        providerId: "deepseek",
        resolvedVoiceId: null,
        audioDurationMs: 0,
        serverTextSha256: sha256Hex("malicious"),
        audioSha256: null,
        contentType: "text/plain",
        payload: new TextEncoder().encode("USER_B_TAMPER"),
      }),
    ).rejects.toMatchObject({ statusCode: 403, errorCode: "PRIVATE_CACHE_FORBIDDEN" });

    // Cross-domain PUBLIC overwrite of PRIVATE key is also forbidden
    await expect(
      harness.cacheRepo.put({
        cacheKey: privKey,
        cacheDomain: "PUBLIC",
        artifactKind: "TEXT_TRANSLATION",
        accountScopeHash: null,
        providerId: "deepseek",
        resolvedVoiceId: null,
        audioDurationMs: 0,
        serverTextSha256: sha256Hex("pub-tamper"),
        audioSha256: null,
        contentType: "text/plain",
        payload: new TextEncoder().encode("PUBLIC_TAMPER"),
      }),
    ).rejects.toMatchObject({ statusCode: 403, errorCode: "PRIVATE_CACHE_FORBIDDEN" });

    // Original User A entry remains untouched and readable by User A
    const readA = await harness.cacheRepo.get({
      cacheKey: privKey,
      cacheDomain: "PRIVATE",
      requesterAccountScopeHash: userA.accountScopeHash,
    });
    expect(Buffer.from(readA?.payload ?? []).toString("utf8")).toBe("USER_A_ORIGINAL_PRIVATE");

    // Requesting a PRIVATE key with cacheDomain: "PUBLIC" is forbidden even with owner's hash
    await expect(
      harness.cacheRepo.get({
        cacheKey: privKey,
        cacheDomain: "PUBLIC",
        requesterAccountScopeHash: userA.accountScopeHash,
      }),
    ).rejects.toMatchObject({ statusCode: 403, errorCode: "PRIVATE_CACHE_FORBIDDEN" });

    // PUBLIC key cannot be returned for PRIVATE query nor overwritten as PRIVATE
    const pubKey = sha256Hex("ownership-pub-key");
    await harness.cacheRepo.put({
      cacheKey: pubKey,
      cacheDomain: "PUBLIC",
      artifactKind: "TEXT_TRANSLATION",
      accountScopeHash: null,
      providerId: "deepseek",
      resolvedVoiceId: null,
      audioDurationMs: 0,
      serverTextSha256: sha256Hex("pub-orig"),
      audioSha256: null,
      contentType: "text/plain",
      payload: new TextEncoder().encode("PUBLIC_ORIGINAL"),
    });

    expect(
      await harness.cacheRepo.get({
        cacheKey: pubKey,
        cacheDomain: "PRIVATE",
        requesterAccountScopeHash: userA.accountScopeHash,
      }),
    ).toBeNull();

    await expect(
      harness.cacheRepo.put({
        cacheKey: pubKey,
        cacheDomain: "PRIVATE",
        artifactKind: "TEXT_TRANSLATION",
        accountScopeHash: userA.accountScopeHash,
        providerId: "deepseek",
        resolvedVoiceId: null,
        audioDurationMs: 0,
        serverTextSha256: sha256Hex("priv-overwrite"),
        audioSha256: null,
        contentType: "text/plain",
        payload: new TextEncoder().encode("PRIV_OVERWRITE"),
      }),
    ).rejects.toMatchObject({ statusCode: 403, errorCode: "PRIVATE_CACHE_FORBIDDEN" });

    const stillPub = await harness.cacheRepo.get({
      cacheKey: pubKey,
      cacheDomain: "PUBLIC",
      requesterAccountScopeHash: null,
    });
    expect(Buffer.from(stillPub?.payload ?? []).toString("utf8")).toBe("PUBLIC_ORIGINAL");
  });

  it("[P0-3] returns exactly 1 hit:false and 9 hit:true with independent payload buffers across 10 concurrent in-process getOrCompute calls", async () => {
    const harness = createHarness();
    const cacheKey = sha256Hex("sf-hit-isolation-10x");
    const generated = new TextEncoder().encode("IMMUTABLE_AUDIO_SLICE_BYTES");
    let computeCount = 0;

    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        harness.cacheRepo.getOrCompute(
          {
            cacheKey,
            cacheDomain: "PUBLIC",
            artifactKind: "AUDIO_SLICE",
            requesterAccountScopeHash: null,
          },
          async () => {
            computeCount += 1;
            await new Promise((resolve) => setTimeout(resolve, 20));
            return {
              providerId: "dashscope",
              resolvedVoiceId: "zh-CN-HostMain",
              audioDurationMs: 2_000,
              serverTextSha256: sha256Hex("sf-10x"),
              audioSha256: sha256Hex(generated),
              contentType: "audio/mp4",
              payload: Uint8Array.from(generated),
            };
          },
        ),
      ),
    );

    expect(computeCount).toBe(1);
    const misses = results.filter((entry) => !entry.hit);
    const hits = results.filter((entry) => entry.hit);
    expect(misses).toHaveLength(1);
    expect(hits).toHaveLength(9);

    // Mutating one caller's buffer MUST NOT affect any other caller's buffer
    const firstResult = results[0];
    expect(firstResult).toBeDefined();
    if (firstResult) {
      firstResult.payload[0] = (firstResult.payload[0] ?? 0) ^ 0xff;
    }
    for (let idx = 1; idx < results.length; idx += 1) {
      expect(Buffer.from(results[idx]?.payload ?? [])).toEqual(Buffer.from(generated));
    }
  });

  it("[P1-2] validates token bucket requestedTokens and prevents token minting under clock skew rollback", async () => {
    let currentMs = Date.UTC(2026, 10, 26, 12, 0, 10);
    const redis = new InMemoryRedisAdapter({ nowMs: () => currentMs });
    const bucket = new TokenBucketRateLimiter(redis, {
      namespace: "skew",
      capacity: 2,
      refillPerSec: 1,
      ttlMs: 60_000,
      nowMs: () => currentMs,
    });

    await expect(bucket.consume("acct1", 0)).rejects.toThrow();
    await expect(bucket.consume("acct1", -2)).rejects.toThrow();
    await expect(bucket.consume("acct1", Number.NaN)).rejects.toThrow();
    await expect(bucket.consume("acct1", 3)).rejects.toThrow();

    expect((await bucket.consume("acct1", 1)).allowed).toBe(true);
    expect((await bucket.consume("acct1", 1)).allowed).toBe(true);
    expect((await bucket.consume("acct1", 1)).allowed).toBe(false);

    // Clock rolls backward 5 seconds due to skew, then returns to original wall clock
    currentMs -= 5_000;
    expect((await bucket.consume("acct1", 1)).allowed).toBe(false);

    currentMs += 5_000;
    expect((await bucket.consume("acct1", 1)).allowed).toBe(false);

    // Advancing genuinely 1.1s past high-water timestamp refills 1 token
    currentMs += 1_100;
    expect((await bucket.consume("acct1", 1)).allowed).toBe(true);
  });

  it("[P1-1 & P2-1] enforces DDL trigger/REVOKE/schema parity and InMemoryServerDatabase uniqueness parity", async () => {
    const schemaSrc = fs.readFileSync(
      path.join(SERVER_ROOT, "src", "platform", "db", "schema.ts"),
      "utf8",
    );
    const initSql = fs.readFileSync(
      path.join(SERVER_ROOT, "drizzle", "0001_initial_schema.sql"),
      "utf8",
    );
    const rolesSql = fs.readFileSync(
      path.join(SERVER_ROOT, "drizzle", "0002_roles_and_grants.sql"),
      "utf8",
    );

    expect(rolesSql).toContain("trg_admin_audit_log_no_truncate");
    expect(rolesSql).toMatch(/BEFORE\s+TRUNCATE\s+ON\s+admin_audit_log/i);
    expect(rolesSql).toMatch(/GRANT\s+USAGE\s+ON\s+SCHEMA\s+public\s+TO\s+admin_limited/i);
    expect(rolesSql).toMatch(
      /REVOKE\s+ALL\s+ON\s+TABLE\s+users\s*,\s*user_keys\s*,\s*sessions\s+FROM\s+PUBLIC/i,
    );

    const schemaChecks = Array.from(
      schemaSrc.matchAll(/check\(\s*"(chk_[a-z0-9_]+)"/g),
      (m) => m[1],
    ).sort();
    const sqlChecks = Array.from(
      initSql.matchAll(/CONSTRAINT\s+(chk_[a-z0-9_]+)\s+CHECK/g),
      (m) => m[1],
    ).sort();
    expect(schemaChecks.length).toBeGreaterThanOrEqual(25);
    expect(schemaChecks).toEqual(sqlChecks);

    for (const vendorCheck of [
      "chk_vendor_usage_seq",
      "chk_vendor_usage_input_tokens",
      "chk_vendor_usage_output_tokens",
      "chk_vendor_usage_cached_input_tokens",
      "chk_vendor_usage_billed_chars",
      "chk_vendor_usage_billed_tokens",
    ]) {
      expect(schemaChecks).toContain(vendorCheck);
    }

    // Verify InMemoryServerDatabase uniqueness parity
    const db = new InMemoryServerDatabase();
    const now = new Date(Date.UTC(2026, 10, 26, 12, 0, 0));
    await db.withTransaction(async (tx) => {
      await tx.upsertAuditSubject({ subjectRef: "sub_old", userId: "u_sub", createdAt: now });
      await tx.upsertAuditSubject({ subjectRef: "sub_new", userId: "u_sub", createdAt: now });
      const current = await tx.findAuditSubjectByUserId("u_sub");
      expect(current?.subjectRef).toBe("sub_new");
      expect(await tx.deleteAuditSubjectByUserId("u_sub")).toBe(true);
      expect(await tx.findAuditSubjectByUserId("u_sub")).toBeNull();

      await tx.createSession({
        sessionId: "sess_dup",
        userId: "u_sub",
        refreshTokenHash: sha256Hex("r1"),
        sessionKeyEnc: "k1",
        revokedAt: null,
        expiresAt: new Date(now.getTime() + 60_000),
        createdAt: now,
      });
      await expect(
        tx.createSession({
          sessionId: "sess_dup",
          userId: "u_sub",
          refreshTokenHash: sha256Hex("r2"),
          sessionKeyEnc: "k2",
          revokedAt: null,
          expiresAt: new Date(now.getTime() + 60_000),
          createdAt: now,
        }),
      ).rejects.toThrow("UNIQUE_CONSTRAINT_VIOLATION:sessions.session_id");

      await tx.insertErasureReceipt({
        receiptId: "erc_dup",
        accountScopeHash: sha256Hex("s1"),
        regionCode: "Global-Region",
        status: "COMPLETED",
        destroyedDek: true,
        deletedPrivateObjects: 0,
        revokedSessions: 0,
        completedAt: now,
      });
      await expect(
        tx.insertErasureReceipt({
          receiptId: "erc_dup",
          accountScopeHash: sha256Hex("s1"),
          regionCode: "Global-Region",
          status: "COMPLETED",
          destroyedDek: true,
          deletedPrivateObjects: 0,
          revokedSessions: 0,
          completedAt: now,
        }),
      ).rejects.toThrow("UNIQUE_CONSTRAINT_VIOLATION:erasure_receipts.receipt_id");
    });
  });
});
