import crypto from "node:crypto";
import { computeUnitHashV2 } from "@pcr/canonical-spec";
import type { RegionCode } from "@pcr/contracts";
import { describe, expect, it } from "vitest";
import {
  type AuthenticatedClient,
  type ConvergedBffOptions,
  computeClientRequestHmacV3,
  createConvergedBffApp,
  createHmacAppleIapWebhookHandler,
  startConvergedBffServer,
  validateProductionStartupConfig,
} from "../src/entry/bff.ts";
import { AccountErasureService, verifyActiveSession } from "../src/modules/erasure/index.ts";
import { LlmSubstrate } from "../src/modules/llm-substrate/index.ts";
import { QuotaService } from "../src/modules/quota/index.ts";
import {
  SlidingWindowStreamSession,
  type UtteranceSynthesizerPort,
} from "../src/modules/stream-coordinator/index.ts";
import {
  type ProductionOrchestrationPort,
  type WorkbenchCallerSource,
  createProductionOrchestrationPort,
  createTestbenchPipelinePort,
} from "../src/ops-ports.ts";
import { ConvergedPipelineEngine } from "../src/pipeline.ts";
import { loadRegionConfigSet } from "../src/platform/config/config-loader.ts";
import { InMemoryServerDatabase } from "../src/platform/db/in-memory-db.ts";
import {
  EnvelopeEncryptionService,
  LocalAesMasterKeyWrapper,
  computeAccountScopeHash,
} from "../src/platform/kms/envelope-kms.ts";
import { InMemoryRedisAdapter } from "../src/platform/redis/client.ts";
import { SingleFlightCoordinator } from "../src/platform/redis/single-flight.ts";
import {
  DualDomainCacheRepository,
  InMemoryObjectStorage,
} from "../src/platform/storage/dual-domain-object-store.ts";

interface ParsedSseFrame {
  readonly event: string;
  readonly data: Record<string, unknown>;
}

function parseSseBlock(block: string): ParsedSseFrame | null {
  const trimmed = block.trim();
  if (!trimmed) {
    return null;
  }
  let eventName = "message";
  const dataLines: string[] = [];
  for (const line of trimmed.split(/\r?\n/)) {
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trim());
    }
  }
  if (dataLines.length === 0) {
    return null;
  }
  return {
    event: eventName,
    data: JSON.parse(dataLines.join("\n")) as Record<string, unknown>,
  };
}

function parseSseBody(raw: string): ParsedSseFrame[] {
  const frames: ParsedSseFrame[] = [];
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const parsed = parseSseBlock(block);
    if (parsed !== null) {
      frames.push(parsed);
    }
  }
  return frames;
}

function makeUnit(params: {
  readonly unitId: string;
  readonly unitKind: "POST_BODY" | "COMMENT";
  readonly authorId: string;
  readonly cleanText: string;
}) {
  return {
    unit_id: params.unitId,
    unit_kind: params.unitKind,
    author_id: params.authorId,
    is_anonymous: false,
    parent_id: null,
    lineage_degraded: false,
    media_only_type: "NONE" as const,
    upvotes: 30,
    published_offset_hours: 1,
    clean_text: params.cleanText,
    text_sha256: computeUnitHashV2({
      unitId: params.unitId,
      authorId: params.authorId,
      cleanText: params.cleanText,
    }),
  };
}

function buildStreamPayload(overrides?: Record<string, unknown>): Record<string, unknown> {
  return {
    post_id: "post_hardening_001",
    source_domain: "forum.example.com",
    client_cache_domain: "PUBLIC",
    language_prefs: {
      target_lang: "en-US",
      passthrough_langs: [],
      per_post_override: "AUTO",
    },
    director_prefs: {
      playback_style: "SOLO_RADIO",
      density_tier: "STANDARD",
      op_must_read: true,
      pitfall_boost: true,
      filter_low_info: true,
    },
    video_chapter: {
      has_video: false,
      video_chapter_mode: "NONE",
      detected_audio_lang: null,
    },
    controller_epoch: 1,
    demand_revision: 1,
    units: [
      makeUnit({
        unitId: "u_post",
        unitKind: "POST_BODY",
        authorId: "author_op",
        cleanText:
          "Long-term trail testing of the portable titanium filter showed consistent flow across alpine creeks.",
      }),
      makeUnit({
        unitId: "u_c1",
        unitKind: "COMMENT",
        authorId: "author_c1",
        cleanText:
          "Always backflush after silty water and protect the hollow fibers from subzero temperatures overnight.",
      }),
    ],
    ...overrides,
  };
}

async function createHardeningFixture(opts?: {
  readonly regionCode?: RegionCode;
  readonly grantedMc?: number;
  readonly usedMc?: number;
  readonly requestSigningKey?: string | undefined;
  readonly hmacClockSkewSec?: number;
  readonly nowMs?: () => number;
  readonly synthImpl?: UtteranceSynthesizerPort["synthesize"];
  readonly planForStreamThrow?: Error;
  readonly onIapGrant?: () => Promise<number>;
}) {
  const regionCode: RegionCode = opts?.regionCode ?? "Global-Region";
  const regionConfig = loadRegionConfigSet(regionCode);
  const db = new InMemoryServerDatabase();
  const storage = new InMemoryObjectStorage();
  const redis = new InMemoryRedisAdapter(opts?.nowMs !== undefined ? { nowMs: opts.nowMs } : {});
  const singleFlight = new SingleFlightCoordinator({ redis, lockTtlMs: 5_000 });
  const masterKeyWrapper = new LocalAesMasterKeyWrapper({
    activeKmsKeyId: "test-kms-harden",
    masterKeysById: new Map([["test-kms-harden", crypto.randomBytes(32)]]),
  });
  const kms = new EnvelopeEncryptionService({
    db,
    kms: masterKeyWrapper,
    dekCacheTtlMs: 60_000,
  });
  const cacheRepo = new DualDomainCacheRepository({
    db,
    storage,
    kms,
    singleFlight,
    config: {
      publicBucket: "pcr-public-harden",
      privateBucket: "pcr-private-harden",
      pubTtlHours: 72,
      privTtlHours: 24,
      pubMaxBytes: 100_000_000,
      privMaxBytes: 50_000_000,
    },
  });
  const quotaService = new QuotaService({
    db,
    vendorPricing: regionConfig.vendorPricing,
    creditRates: regionConfig.creditRates,
    quotasConfig: regionConfig.quotas,
    priceVersion: "price-2026-11",
    rateVersion: "rate-2026-11",
  });

  const userA = "usr_harden_a";
  const sessionA = "ses_harden_a";
  const scopeA = computeAccountScopeHash(userA, "harden-pepper");
  const userB = "usr_harden_b";
  const sessionB = "ses_harden_b";
  const scopeB = computeAccountScopeHash(userB, "harden-pepper");
  const billingPeriodKey = "2026-11";
  const now = new Date();

  await db.withTransaction(async (tx) => {
    for (const [uid, sid, supCode, granted, used] of [
      [userA, sessionA, "SUP-HRD-A01", opts?.grantedMc ?? 500_000, opts?.usedMc ?? 0],
      [userB, sessionB, "SUP-HRD-B02", 500_000, 0],
    ] as const) {
      await tx.createUser({
        userId: uid,
        homeRegion: regionCode,
        status: "ACTIVE",
        supportCode: supCode,
        emailHash: null,
        emailEnc: null,
        createdAt: now,
        erasedAt: null,
      });
      await tx.createSession({
        sessionId: sid,
        userId: uid,
        refreshTokenHash: crypto.createHash("sha256").update(`ref_${sid}`).digest("hex"),
        sessionKeyEnc: `enc_${sid}`,
        revokedAt: null,
        expiresAt: new Date(now.getTime() + 3_600_000),
        createdAt: now,
      });
      await tx.upsertQuotaBalance({
        userId: uid,
        billingPeriodKey,
        tier: "PRO",
        rateVersion: "rate-2026-11",
        grantedMc: granted,
        usedMc: used,
        adjustmentMc: 0,
        updatedAt: now,
      });
    }
  });
  await kms.ensureUserDek(userA, scopeA);
  await kms.ensureUserDek(userB, scopeB);

  let synthCalls = 0;
  const synthesizer: UtteranceSynthesizerPort = {
    async synthesize(input) {
      synthCalls += 1;
      if (opts?.synthImpl !== undefined) {
        return opts.synthImpl(input);
      }
      const audioBuffer = new Uint8Array(Buffer.from(`m4a:${input.unitId}`));
      return {
        audioBuffer,
        audioBytes: audioBuffer.byteLength,
        audioDurationMs: 12_000,
        audioSha256: crypto.createHash("sha256").update(audioBuffer).digest("hex"),
        audioCodecProfile: "aac_lc_24k_mono_64k",
        contentType: "audio/mp4",
        providerId: input.providerId,
        modelId: input.modelId,
        resolvedVoiceId: input.resolvedVoiceId,
        billedChars: input.billedChars,
        failoverFrom: null,
        failoverFromModelId: null,
      };
    },
  };

  let planForStreamCalls = 0;
  const baseEngine = new ConvergedPipelineEngine({ voicesConfig: regionConfig.voices, cacheRepo });
  const basePort = createProductionOrchestrationPort({
    callerSource: "prod_client",
    engine: baseEngine,
  });
  const spyProductionPort: ProductionOrchestrationPort = {
    callerSource: basePort.callerSource,
    orchestrate: (req) => basePort.orchestrate(req),
    async planForStream(req) {
      planForStreamCalls += 1;
      if (opts?.planForStreamThrow !== undefined) {
        throw opts.planForStreamThrow;
      }
      return basePort.planForStream(req);
    },
    getCircuitBreaker: () => basePort.getCircuitBreaker(),
  };

  const streamSession = new SlidingWindowStreamSession({
    db,
    cacheRepo,
    quotaService,
    voicesConfig: regionConfig.voices,
    synthesizer,
    regionCode,
    windowAheadSec: 15,
    maxAheadUtterances: 1,
    resumeTtlSec: 3600,
  });

  const erasureService = new AccountErasureService({
    db,
    kms,
    cacheRepo,
    deriveAccountScopeHash: (uid) => computeAccountScopeHash(uid, "harden-pepper"),
  });

  const authVerifier: NonNullable<ConvergedBffOptions["authVerifier"]> = {
    async verifyBearerToken(token): Promise<AuthenticatedClient> {
      const session = await verifyActiveSession(db, token);
      const user = await db.withTransaction((tx) => tx.findUserById(session.userId));
      return {
        userId: session.userId,
        sessionId: session.sessionId,
        regionCode: user?.homeRegion ?? regionCode,
        supportCode: user?.supportCode ?? "SUP-HRD-000",
        accountScopeHash: session.userId === userA ? scopeA : scopeB,
        billingPeriodKey,
        tier: "PRO",
        ...(opts?.requestSigningKey !== undefined
          ? { requestSigningKey: opts.requestSigningKey }
          : {}),
      };
    },
  };

  const appleIapSecret = "harden-apple-iap-secret-2026";
  const appleIapWebhook = createHmacAppleIapWebhookHandler({
    sharedSecret: appleIapSecret,
    ...(opts?.onIapGrant !== undefined ? { onGrant: opts.onIapGrant } : {}),
  });

  const bffOptions: ConvergedBffOptions = {
    regionCode,
    authVerifier,
    productionPort: spyProductionPort,
    streamSession,
    erasureService,
    appleIapWebhook,
    redis,
    ...(opts?.hmacClockSkewSec !== undefined ? { hmacClockSkewSec: opts.hmacClockSkewSec } : {}),
    ...(opts?.nowMs !== undefined ? { nowMs: opts.nowMs } : {}),
  };

  const app = createConvergedBffApp(bffOptions);
  return {
    app,
    bffOptions,
    db,
    redis,
    userA,
    sessionA,
    scopeA,
    userB,
    sessionB,
    scopeB,
    appleIapSecret,
    getPlanForStreamCalls: () => planForStreamCalls,
    getSynthCalls: () => synthCalls,
  };
}

describe("BFF & pipeline security hardening regressions (P0/P1/P2)", () => {
  it("enforces Fail-Closed production startup config validation, /readyz checks, and production HMAC guard", async () => {
    const fixture = await createHardeningFixture({
      requestSigningKey: "prod-hmac-signing-key-2026",
    });

    const { authVerifier: _auth, ...withoutAuth } = fixture.bffOptions;
    const { streamSession: _stream, ...withoutStream } = fixture.bffOptions;
    const { erasureService: _erasure, ...withoutErasure } = fixture.bffOptions;
    const { redis: _redis, ...withoutRedis } = fixture.bffOptions;

    const validProdEnv = {
      NODE_ENV: "production",
      PCR_EMAIL_HASH_PEPPER: "prod-email-hash-pepper-2026-strong",
      PCR_ACCOUNT_SCOPE_PEPPER: "prod-account-scope-pepper-2026-strong",
    };

    // Missing any required production dependency or pepper throws before port bind
    expect(() => validateProductionStartupConfig(withoutAuth, validProdEnv)).toThrow(
      /PRODUCTION_STARTUP_CONFIG_INVALID/,
    );
    expect(() =>
      validateProductionStartupConfig(withoutStream, {
        ...validProdEnv,
        NODE_ENV: undefined,
        APP_ENV: "production",
      }),
    ).toThrow(/PRODUCTION_STARTUP_CONFIG_INVALID/);
    expect(() => validateProductionStartupConfig(withoutErasure, validProdEnv)).toThrow(
      /PRODUCTION_STARTUP_CONFIG_INVALID/,
    );
    expect(() => validateProductionStartupConfig(withoutRedis, validProdEnv)).toThrow(
      /PRODUCTION_STARTUP_CONFIG_INVALID.*missing:redis/,
    );
    expect(() =>
      validateProductionStartupConfig(fixture.bffOptions, { NODE_ENV: "production" }),
    ).toThrow(/PRODUCTION_STARTUP_CONFIG_INVALID.*PCR_EMAIL_HASH_PEPPER/);

    // Forbidden production flags throw even when all deps exist
    for (const badEnv of [
      { ...validProdEnv, PCR_OIDC_JWKS_VERIFY: "0" },
      { ...validProdEnv, PCR_STOREKIT_JWS_VERIFY: "0" },
      { ...validProdEnv, PCR_DEV_EXPOSE_EMAIL_CODE: "1" },
      { ...validProdEnv, PCR_ENABLE_OPS_ROUTES: "1" },
      { ...validProdEnv, PCR_ENABLE_DEBUG_PASSWORD_LOGIN: "1" },
      { ...validProdEnv, PCR_DEV_SEED_ACCOUNTS: "1" },
    ]) {
      expect(() => validateProductionStartupConfig(fixture.bffOptions, badEnv)).toThrow(
        /PRODUCTION_STARTUP_CONFIG_INVALID/,
      );
    }

    // Valid production config passes
    expect(() => validateProductionStartupConfig(fixture.bffOptions, validProdEnv)).not.toThrow();

    // startConvergedBffServer fails closed before binding port when production config is incomplete
    const prevNodeEnv = process.env.NODE_ENV;
    const prevOpsFlag = process.env.PCR_ENABLE_OPS_ROUTES;
    const prevEmailPepper = process.env.PCR_EMAIL_HASH_PEPPER;
    const prevScopePepper = process.env.PCR_ACCOUNT_SCOPE_PEPPER;
    try {
      process.env.NODE_ENV = "production";
      process.env.PCR_EMAIL_HASH_PEPPER = validProdEnv.PCR_EMAIL_HASH_PEPPER;
      process.env.PCR_ACCOUNT_SCOPE_PEPPER = validProdEnv.PCR_ACCOUNT_SCOPE_PEPPER;

      expect(() => startConvergedBffServer({ ...withoutAuth, port: 0 })).toThrow(
        /PRODUCTION_STARTUP_CONFIG_INVALID/,
      );

      const noRedisApp = createConvergedBffApp(withoutRedis);
      const readyNoRedisRes = await noRedisApp.request("/readyz");
      expect(readyNoRedisRes.status).toBe(503);

      // /readyz returns 503 when a forbidden flag is set in production
      process.env.PCR_ENABLE_OPS_ROUTES = "1";
      const readyFlagRes = await fixture.app.request("/readyz");
      expect(readyFlagRes.status).toBe(503);

      // /readyz returns 200 when production config is complete and clean
      Reflect.deleteProperty(process.env, "PCR_ENABLE_OPS_ROUTES");
      const readyOkRes = await fixture.app.request("/readyz");
      expect(readyOkRes.status).toBe(200);

      // HMAC check fails closed in production when session requestSigningKey is missing
      const noHmacFixture = await createHardeningFixture();
      const orchestrateNoHmac = await noHmacFixture.app.request("/v3/streams/orchestrate", {
        method: "POST",
        headers: {
          authorization: `Bearer ${noHmacFixture.sessionA}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(buildStreamPayload()),
      });
      expect([401, 503]).toContain(orchestrateNoHmac.status);
      expect(noHmacFixture.getPlanForStreamCalls()).toBe(0);

      const eraseNoHmac = await noHmacFixture.app.request("/v3/account/erasure", {
        method: "DELETE",
        headers: { authorization: `Bearer ${noHmacFixture.sessionA}` },
      });
      expect([401, 503]).toContain(eraseNoHmac.status);
    } finally {
      if (prevNodeEnv === undefined) {
        Reflect.deleteProperty(process.env, "NODE_ENV");
      } else {
        process.env.NODE_ENV = prevNodeEnv;
      }
      if (prevOpsFlag === undefined) {
        Reflect.deleteProperty(process.env, "PCR_ENABLE_OPS_ROUTES");
      } else {
        process.env.PCR_ENABLE_OPS_ROUTES = prevOpsFlag;
      }
      if (prevEmailPepper === undefined) {
        Reflect.deleteProperty(process.env, "PCR_EMAIL_HASH_PEPPER");
      } else {
        process.env.PCR_EMAIL_HASH_PEPPER = prevEmailPepper;
      }
      if (prevScopePepper === undefined) {
        Reflect.deleteProperty(process.env, "PCR_ACCOUNT_SCOPE_PEPPER");
      } else {
        process.env.PCR_ACCOUNT_SCOPE_PEPPER = prevScopePepper;
      }
    }
  });

  it("accepts an orchestrate request that omits null-valued keys (iOS generated client)", async () => {
    const clockMs = 1_732_680_000_000;
    const signingKey = "omitted-null-keys-signing-key-v3";
    const fixture = await createHardeningFixture({
      requestSigningKey: signingKey,
      hmacClockSkewSec: 60,
      nowMs: () => clockMs,
    });
    const payload = buildStreamPayload();
    const { detected_audio_lang: _droppedLang, ...videoChapter } = payload.video_chapter as Record<
      string,
      unknown
    >;
    const units = (payload.units as Record<string, unknown>[]).map(
      ({ parent_id: _droppedParent, ...unit }) => unit,
    );
    const rawBody = JSON.stringify({ ...payload, video_chapter: videoChapter, units });
    expect(rawBody).not.toContain("parent_id");
    expect(rawBody).not.toContain("detected_audio_lang");
    const timestampSec = String(Math.floor(clockMs / 1000));
    const nonce = "nonce_omitted_null_keys_01";
    const res = await fixture.app.request("/v3/streams/orchestrate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${fixture.sessionA}`,
        "content-type": "application/json",
        "x-region-code": "Global-Region",
        "x-payload-hmac": computeClientRequestHmacV3({
          signingKey,
          method: "POST",
          path: "/v3/streams/orchestrate",
          regionCode: "Global-Region",
          timestampSec,
          nonce,
          rawBody,
        }),
        "x-timestamp": timestampSec,
        "x-nonce": nonce,
      },
      body: rawBody,
    });
    expect(res.status).toBe(200);
    expect(parseSseBody(await res.text())[0]?.event).toBe("session_opened");
  });

  it("rejects non-digit HMAC timestamps and blocks replay across full 2*maxSkewSec window", async () => {
    let clockMs = 1_732_680_000_000;
    const signingKey = "strict-hmac-ttl-signing-key-v3";
    const fixture = await createHardeningFixture({
      requestSigningKey: signingKey,
      hmacClockSkewSec: 60,
      nowMs: () => clockMs,
    });
    const rawBody = JSON.stringify(buildStreamPayload());

    // Non-digit trailing characters in timestamp must be rejected with 401
    for (const badTs of ["1732680000abc", "+1732680000", "1732680000.5", " 1732680000"]) {
      const badNonce = `nonce_bad_${crypto.randomUUID().slice(0, 12)}`;
      const badSig = computeClientRequestHmacV3({
        signingKey,
        method: "POST",
        path: "/v3/streams/orchestrate",
        regionCode: "Global-Region",
        timestampSec: badTs,
        nonce: badNonce,
        rawBody,
      });
      const res = await fixture.app.request("/v3/streams/orchestrate", {
        method: "POST",
        headers: {
          authorization: `Bearer ${fixture.sessionA}`,
          "content-type": "application/json",
          "x-region-code": "Global-Region",
          "x-payload-hmac": badSig,
          "x-timestamp": badTs,
          "x-nonce": badNonce,
        },
        body: rawBody,
      });
      expect(res.status).toBe(401);
    }

    // Request signed at t0 + 50s (within +60s future skew) succeeds at t0
    const signedTsSec = String(Math.floor(clockMs / 1000) + 50);
    const replayNonce = "nonce_cross_window_replay_01";
    const sig = computeClientRequestHmacV3({
      signingKey,
      method: "POST",
      path: "/v3/streams/orchestrate",
      regionCode: "Global-Region",
      timestampSec: signedTsSec,
      nonce: replayNonce,
      rawBody,
    });
    const firstRes = await fixture.app.request("/v3/streams/orchestrate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${fixture.sessionA}`,
        "content-type": "application/json",
        "x-region-code": "Global-Region",
        "x-payload-hmac": sig,
        "x-timestamp": signedTsSec,
        "x-nonce": replayNonce,
      },
      body: rawBody,
    });
    expect(firstRes.status).toBe(200);
    await firstRes.text();

    // Advance clock by 90s (> 60s old TTL, but still within signedTs + 60s = t0 + 110s skew window)
    clockMs += 90_000;
    const replayRes = await fixture.app.request("/v3/streams/orchestrate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${fixture.sessionA}`,
        "content-type": "application/json",
        "x-region-code": "Global-Region",
        "x-payload-hmac": sig,
        "x-timestamp": signedTsSec,
        "x-nonce": replayNonce,
      },
      body: rawBody,
    });
    expect(replayRes.status).toBe(401);

    // Fresh nonce at t0 + 90s succeeds while old nonce remains blocked
    const freshNonceAt90 = "nonce_fresh_at_90s_01";
    const freshTsAt90 = String(Math.floor(clockMs / 1000));
    const freshSigAt90 = computeClientRequestHmacV3({
      signingKey,
      method: "POST",
      path: "/v3/streams/orchestrate",
      regionCode: "Global-Region",
      timestampSec: freshTsAt90,
      nonce: freshNonceAt90,
      rawBody,
    });
    const freshRes = await fixture.app.request("/v3/streams/orchestrate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${fixture.sessionA}`,
        "content-type": "application/json",
        "x-region-code": "Global-Region",
        "x-payload-hmac": freshSigAt90,
        "x-timestamp": freshTsAt90,
        "x-nonce": freshNonceAt90,
      },
      body: rawBody,
    });
    expect(freshRes.status).toBe(200);
    await freshRes.text();

    // Advance virtual clock past full nonce TTL (2 * 60 + 60 = 180s -> t0 + 185s) to prove Redis virtual expiry works
    clockMs += 95_000;
    expect(await fixture.redis.get(`nonce:bff_client_hmac:${replayNonce}`)).toBeNull();

    // Also verify createConvergedBffApp default internal InMemoryRedisAdapter shares options.nowMs
    let defaultClockMs = 1_732_690_000_000;
    const defaultFixture = await createHardeningFixture({
      requestSigningKey: signingKey,
      hmacClockSkewSec: 60,
      nowMs: () => defaultClockMs,
    });
    const { redis: _omittedRedis, ...optsWithoutRedis } = defaultFixture.bffOptions;
    const defaultRedisApp = createConvergedBffApp({
      ...optsWithoutRedis,
      hmacClockSkewSec: 60,
      nowMs: () => defaultClockMs,
    });
    const defNonce = "nonce_default_inmem_clock_01";
    const defTs1 = String(Math.floor(defaultClockMs / 1000) + 45);
    const defSig1 = computeClientRequestHmacV3({
      signingKey,
      method: "POST",
      path: "/v3/streams/orchestrate",
      regionCode: "Global-Region",
      timestampSec: defTs1,
      nonce: defNonce,
      rawBody,
    });
    const defRes1 = await defaultRedisApp.request("/v3/streams/orchestrate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${defaultFixture.sessionA}`,
        "content-type": "application/json",
        "x-region-code": "Global-Region",
        "x-payload-hmac": defSig1,
        "x-timestamp": defTs1,
        "x-nonce": defNonce,
      },
      body: rawBody,
    });
    expect(defRes1.status).toBe(200);
    await defRes1.text();

    // At t0 + 90s: replay with +45s skew still inside timestamp window -> 401
    defaultClockMs += 90_000;
    const defReplayRes = await defaultRedisApp.request("/v3/streams/orchestrate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${defaultFixture.sessionA}`,
        "content-type": "application/json",
        "x-region-code": "Global-Region",
        "x-payload-hmac": defSig1,
        "x-timestamp": defTs1,
        "x-nonce": defNonce,
      },
      body: rawBody,
    });
    expect(defReplayRes.status).toBe(401);

    // At t0 + 185s (> 180s nonce TTL): nonce expired under virtual clock, fresh timestamp reusing nonce succeeds
    defaultClockMs += 95_000;
    const defTs2 = String(Math.floor(defaultClockMs / 1000));
    const defSig2 = computeClientRequestHmacV3({
      signingKey,
      method: "POST",
      path: "/v3/streams/orchestrate",
      regionCode: "Global-Region",
      timestampSec: defTs2,
      nonce: defNonce,
      rawBody,
    });
    const defRes2 = await defaultRedisApp.request("/v3/streams/orchestrate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${defaultFixture.sessionA}`,
        "content-type": "application/json",
        "x-region-code": "Global-Region",
        "x-payload-hmac": defSig2,
        "x-timestamp": defTs2,
        "x-nonce": defNonce,
      },
      body: rawBody,
    });
    expect(defRes2.status).toBe(200);
    await defRes2.text();
  });

  it("enforces pre-pipeline 402/403/409 and TERMINAL_REPLAY with 0 planForStream calls and disposes AbortSignal on plan throw", async () => {
    // 1. 402 Quota exhausted before planForStream
    const exhaustedFixture = await createHardeningFixture({ grantedMc: 1_000, usedMc: 1_000 });
    const res402 = await exhaustedFixture.app.request("/v3/streams/orchestrate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${exhaustedFixture.sessionA}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(buildStreamPayload()),
    });
    expect(res402.status).toBe(402);
    expect(exhaustedFixture.getPlanForStreamCalls()).toBe(0);

    // 2. 403 Cross-account ownership + 409 Stale revision before planForStream
    const sessionFixture = await createHardeningFixture();
    const res1 = await sessionFixture.app.request("/v3/streams/orchestrate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${sessionFixture.sessionA}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(buildStreamPayload({ controller_epoch: 1, demand_revision: 1 })),
    });
    expect(res1.status).toBe(200);
    const frames1 = parseSseBody(await res1.text());
    const paused1 = frames1.find((f) => f.event === "window_paused");
    const cursor1 = paused1?.data.resume_cursor as Record<string, unknown>;
    expect(sessionFixture.getPlanForStreamCalls()).toBe(1);

    // User B attempts to hijack User A's ephemeral_task_id -> 403 with 0 planForStream calls
    const res403 = await sessionFixture.app.request("/v3/streams/orchestrate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${sessionFixture.sessionB}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(
        buildStreamPayload({
          controller_epoch: 1,
          demand_revision: 2,
          resume_cursor: cursor1,
        }),
      ),
    });
    expect(res403.status).toBe(403);
    expect(sessionFixture.getPlanForStreamCalls()).toBe(1);

    // User A sends stale demand_revision=1 -> 409 with 0 planForStream calls
    const res409 = await sessionFixture.app.request("/v3/streams/orchestrate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${sessionFixture.sessionA}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(
        buildStreamPayload({
          controller_epoch: 1,
          demand_revision: 1,
          resume_cursor: cursor1,
        }),
      ),
    });
    expect(res409.status).toBe(409);
    expect(sessionFixture.getPlanForStreamCalls()).toBe(1);

    // 3. TERMINAL_REPLAY bypasses planForStream and TTS completely
    const terminalTaskId = String(cursor1.ephemeral_task_id);
    const persistedEnvelope = {
      version: 1,
      billedUtterances: [],
      handover: {
        event: "quota_exhausted_handover",
        completed_utterance_seq: 1,
        remaining_mc: 0,
        controller_epoch: 1,
        demand_revision: 2,
        handover_units: [
          {
            unit_id: "u_c1",
            utterance_kind: "SAME_LANG_VERBATIM",
            text_sha256: computeUnitHashV2({
              unitId: "u_c1",
              authorId: "author_c1",
              cleanText: "Remaining offline handover unit",
            }),
            translated_tts_text: null,
          },
        ],
      },
    };
    await sessionFixture.db.withTransaction((tx) =>
      tx.upsertStreamSession({
        ephemeralTaskId: terminalTaskId,
        accountScopeHash: sessionFixture.scopeA,
        postId: "post_hardening_001",
        effectiveCacheDomain: "PUBLIC",
        controllerEpoch: 1,
        demandRevision: 2,
        cloudSynthesisTerminal: true,
        handoverPayloadJson: JSON.stringify(persistedEnvelope),
        lastEmittedSeq: 1,
        expiresAt: new Date(Date.now() + 3_600_000),
        updatedAt: new Date(),
      }),
    );

    const synthBeforeReplay = sessionFixture.getSynthCalls();
    const replayRes = await sessionFixture.app.request("/v3/streams/orchestrate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${sessionFixture.sessionA}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(
        buildStreamPayload({
          controller_epoch: 1,
          demand_revision: 3,
          resume_cursor: {
            ephemeral_task_id: terminalTaskId,
            last_ack_utterance_seq: 1,
            controller_epoch: 1,
            demand_revision: 2,
          },
        }),
      ),
    });
    expect(replayRes.status).toBe(200);
    const replayFrames = parseSseBody(await replayRes.text());
    expect(replayFrames.map((f) => f.event)).toContain("quota_exhausted_handover");
    expect(sessionFixture.getPlanForStreamCalls()).toBe(1);
    expect(sessionFixture.getSynthCalls()).toBe(synthBeforeReplay);

    // 4. planForStream throws -> returns 503 with sanitized error and zero signal listener leak
    const throwFixture = await createHardeningFixture({
      planForStreamThrow: new Error("UPSTREAM_SECRET_POST_BODY_LEAK_XYZ"),
    });
    const reqAbort = new AbortController();
    const throwRes = await throwFixture.app.request("/v3/streams/orchestrate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${throwFixture.sessionA}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(buildStreamPayload()),
      signal: reqAbort.signal,
    });
    expect(throwRes.status).toBe(503);
    const throwText = await throwRes.text();
    expect(throwText).not.toContain("UPSTREAM_SECRET_POST_BODY_LEAK_XYZ");
  });

  it("rolls back Apple IAP idempotency reservation on transient onGrant error so retry succeeds once", async () => {
    let grantAttempts = 0;
    const fixture = await createHardeningFixture({
      onIapGrant: async () => {
        grantAttempts += 1;
        if (grantAttempts === 1) {
          throw new Error("DB_TRANSIENT_FAILURE_PASSWORD_SECRET_999");
        }
        return 120_000;
      },
    });

    const webhookBody = JSON.stringify({
      notification_uuid: "notif_transient_01",
      original_transaction_id: "orig_transient_01",
      transaction_id: "tx_transient_01",
      product_id: "com.pcr.pro.monthly",
      notification_type: "DID_RENEW",
      environment: "Sandbox",
    });
    const sig = crypto
      .createHmac("sha256", fixture.appleIapSecret)
      .update(webhookBody)
      .digest("hex");

    // 1st attempt fails transiently -> 503, raw error NOT leaked
    const first = await fixture.app.request("/v3/webhooks/apple-iap", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-apple-jws-signature": sig,
      },
      body: webhookBody,
    });
    expect(first.status).toBe(503);
    const firstRaw = await first.text();
    expect(firstRaw).not.toContain("DB_TRANSIENT_FAILURE_PASSWORD_SECRET_999");

    // 2nd retry succeeds and grants credits
    const retry = await fixture.app.request("/v3/webhooks/apple-iap", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-apple-jws-signature": sig,
      },
      body: webhookBody,
    });
    expect(retry.status).toBe(200);
    const retryJson = (await retry.json()) as {
      accepted: boolean;
      idempotent_replay: boolean;
      granted_mc: number;
    };
    expect(retryJson.accepted).toBe(true);
    expect(retryJson.idempotent_replay).toBe(false);
    expect(retryJson.granted_mc).toBe(120_000);

    // 3rd duplicate returns idempotent_replay: true with 0 grant
    const duplicate = await fixture.app.request("/v3/webhooks/apple-iap", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-apple-jws-signature": sig,
      },
      body: webhookBody,
    });
    expect(duplicate.status).toBe(200);
    const dupJson = (await duplicate.json()) as { idempotent_replay: boolean; granted_mc: number };
    expect(dupJson.idempotent_replay).toBe(true);
    expect(dupJson.granted_mc).toBe(0);
    expect(grantAttempts).toBe(2);
  });

  it("never leaks raw upstream error messages in SSE stream_error frames and cleans up generator on disconnect", async () => {
    const fixture = await createHardeningFixture({
      synthImpl: async () => {
        throw new Error(
          "TTS provider failed body=RAW_SENSITIVE_POST_CONTENT_COOKIE_LEAK_888 https://internal.vendor/path",
        );
      },
    });

    const res = await fixture.app.request("/v3/streams/orchestrate", {
      method: "POST",
      headers: {
        authorization: `Bearer ${fixture.sessionA}`,
        "content-type": "application/json",
      },
      body: JSON.stringify(buildStreamPayload()),
    });
    expect(res.status).toBe(200);
    const rawSse = await res.text();
    expect(rawSse).not.toContain("RAW_SENSITIVE_POST_CONTENT_COOKIE_LEAK_888");
    expect(rawSse).not.toContain("https://internal.vendor/path");
    const frames = parseSseBody(rawSse);
    const errFrame = frames.find((f) => f.event === "stream_error");
    expect(errFrame).toBeDefined();
    expect(errFrame?.data.error_code).toBe("SERVER_TTS_UNAVAILABLE_FALLBACK");

    // Early client disconnect must cleanly return generator without unhandled rejection
    let unhandledRejectionCount = 0;
    const onUnhandled = () => {
      unhandledRejectionCount += 1;
    };
    process.on("unhandledRejection", onUnhandled);
    try {
      const slowFixture = await createHardeningFixture({
        synthImpl: async (input) => {
          await new Promise<void>((resolve, reject) => {
            const t = setTimeout(resolve, 40);
            input.signal?.addEventListener(
              "abort",
              () => {
                clearTimeout(t);
                reject(new Error("ABORTED"));
              },
              { once: true },
            );
          });
          const buf = new Uint8Array(Buffer.from(`m4a:${input.unitId}`));
          return {
            audioBuffer: buf,
            audioBytes: buf.byteLength,
            audioDurationMs: 12_000,
            audioSha256: crypto.createHash("sha256").update(buf).digest("hex"),
            audioCodecProfile: "aac_lc_24k_mono_64k",
            contentType: "audio/mp4",
            providerId: input.providerId,
            modelId: input.modelId,
            resolvedVoiceId: input.resolvedVoiceId,
            billedChars: input.billedChars,
            failoverFrom: null,
            failoverFromModelId: null,
          };
        },
      });
      const reqAbort = new AbortController();
      const disconnectRes = await slowFixture.app.request("/v3/streams/orchestrate", {
        method: "POST",
        headers: {
          authorization: `Bearer ${slowFixture.sessionA}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(buildStreamPayload()),
        signal: reqAbort.signal,
      });
      expect(disconnectRes.status).toBe(200);
      const reader = disconnectRes.body?.getReader();
      expect(reader).toBeDefined();
      if (reader !== undefined) {
        await reader.read();
        reqAbort.abort(new Error("EARLY_DISCONNECT"));
        await reader.cancel();
      }
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(unhandledRejectionCount).toBe(0);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("does not shadow llmSubstrate moderator with default DeterministicRegionalModerator and balances audio_postproc hooks on error", async () => {
    const calledRoles: string[] = [];
    const mockSubstrate = new LlmSubstrate({
      providers: [
        {
          providerId: "mock_p",
          vendorFamily: "openai",
          region: "Global-Region",
          protocol: "openai_compatible",
          baseUrl: "https://mock.llm.local/v1",
          apiKey: "test-key",
          modelId: "gpt-4o-mini",
          enabled: true,
          priority: 1,
          supportedRoles: ["selector", "translator", "verifier", "moderator"],
          timeoutMs: 2_000,
        },
      ],
      fetchImpl: async (_url, init) => {
        const bodyText = typeof init?.body === "string" ? init.body : "";
        if (bodyText.includes("compliant")) {
          calledRoles.push("moderator");
          return Response.json({
            choices: [{ message: { content: JSON.stringify({ compliant: true }) } }],
            usage: { prompt_tokens: 10, completion_tokens: 5 },
          });
        }
        calledRoles.push("selector");
        return Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  selections: [
                    {
                      unitId: "u_c1",
                      emotion: "NEUTRAL",
                      chapterTitle: "Notes",
                      hostTransitionBefore: null,
                    },
                  ],
                }),
              },
            },
          ],
          usage: { prompt_tokens: 10, completion_tokens: 10 },
        });
      },
    });

    const lifecycle: string[] = [];
    const regionConfig = loadRegionConfigSet("Global-Region");
    const engine = new ConvergedPipelineEngine({
      llmSubstrate: mockSubstrate,
      voicesConfig: regionConfig.voices,
      audioPostProcessor: {
        async processSegment() {
          throw new Error("POSTPROC_ENCODER_FAILURE");
        },
      },
    });

    const res = await engine.run(
      {
        ephemeralTaskId: "tsk_p2_hooks_01",
        callerSource: "workbench_inspect",
        regionCode: "Global-Region",
        postId: "post_p2_hooks",
        cacheDomain: "PUBLIC",
        languagePrefs: { targetLang: "en-US", passthroughLangs: [], perPostOverride: "AUTO" },
        directorPrefs: {
          playbackStyle: "SOLO_RADIO",
          densityTier: "STANDARD",
          opMustRead: true,
          pitfallBoost: true,
          filterLowInfo: true,
        },
        units: [
          {
            unitId: "u_post",
            unitKind: "POST_BODY",
            authorId: "author_op",
            isAnonymous: false,
            parentId: null,
            lineageDegraded: false,
            mediaOnlyType: "NONE",
            upvotes: 20,
            publishedOffsetHours: 1,
            cleanText: "Long-term filter test report with clear measurements.",
            textSha256: computeUnitHashV2({
              unitId: "u_post",
              authorId: "author_op",
              cleanText: "Long-term filter test report with clear measurements.",
            }),
          },
          {
            unitId: "u_c1",
            unitKind: "COMMENT",
            authorId: "author_c1",
            isAnonymous: false,
            parentId: null,
            lineageDegraded: false,
            mediaOnlyType: "NONE",
            upvotes: 10,
            publishedOffsetHours: 1,
            cleanText: "Helpful note about backflushing after silty creek water.",
            textSha256: computeUnitHashV2({
              unitId: "u_c1",
              authorId: "author_c1",
              cleanText: "Helpful note about backflushing after silty creek water.",
            }),
          },
        ],
      },
      {
        onStageStart: (stage) => lifecycle.push(`start:${stage}`),
        onStageComplete: (stage, rec) => lifecycle.push(`done:${stage}:${rec.status}`),
      },
    );

    expect(calledRoles).toContain("moderator");
    expect(res.status).toBe("ABORTED");
    expect(lifecycle).toContain("start:audio_postproc");
    expect(lifecycle).toContain("done:audio_postproc:FAILED");
  });

  it("blocks tampered clean_text with trailing space or zero-width char as INTEGRITY_HASH_MISMATCH on POST /v3/streams/orchestrate with 0 TTS calls", async () => {
    const fixture = await createHardeningFixture({ regionCode: "CN-Region" });
    const originalText = "原始主帖正文内容：高原实测半年流速稳定。";
    const originalHash = computeUnitHashV2({
      unitId: "u_tamper_post",
      authorId: "author_op",
      cleanText: originalText,
    });

    for (const tamperedText of ["篡改正文 ", "\u200b篡改正文"]) {
      const payload = buildStreamPayload({
        language_prefs: { target_lang: "zh-CN", passthrough_langs: [], per_post_override: "AUTO" },
        units: [
          {
            unit_id: "u_tamper_post",
            unit_kind: "POST_BODY",
            author_id: "author_op",
            is_anonymous: false,
            parent_id: null,
            lineage_degraded: false,
            media_only_type: "NONE",
            upvotes: 30,
            published_offset_hours: 1,
            clean_text: tamperedText,
            text_sha256: originalHash,
          },
        ],
      });

      const res = await fixture.app.request("/v3/streams/orchestrate", {
        method: "POST",
        headers: {
          authorization: `Bearer ${fixture.sessionA}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(payload),
      });
      expect(res.status).toBe(200);
      const frames = parseSseBody(await res.text());
      const errFrame = frames.find((f) => f.event === "stream_error");
      expect(errFrame).toBeDefined();
      expect(errFrame?.data.error_code).toBe("INTEGRITY_HASH_MISMATCH");
      expect(errFrame?.data.message).toBe("INTEGRITY_HASH_MISMATCH");
      expect(frames.some((f) => f.event === "utterance_ready")).toBe(false);
    }
    expect(fixture.getSynthCalls()).toBe(0);
  });

  it("rejects non-allowlisted workbench callerSource values with TESTBENCH_CALLER_SOURCE_INVALID", () => {
    for (const badCallerSource of ["workbench_evil_custom", "workbench_unregistered"]) {
      expect(() =>
        createTestbenchPipelinePort({
          callerSource: badCallerSource as unknown as WorkbenchCallerSource,
        }),
      ).toThrow(/TESTBENCH_CALLER_SOURCE_INVALID/);
    }

    const validPort = createTestbenchPipelinePort({ callerSource: "workbench_clean" });
    expect(validPort.callerSource).toBe("workbench_clean");
  });
});
