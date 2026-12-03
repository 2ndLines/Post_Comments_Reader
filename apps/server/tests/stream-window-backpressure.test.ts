import crypto from "node:crypto";
import { computeUnitHashV2 } from "@pcr/canonical-spec";
import type { RegionCode, StreamEvent } from "@pcr/contracts";
import { describe, expect, it } from "vitest";
import { QuotaService } from "../src/modules/quota/index.ts";
import {
  type PlannedStreamUtterance,
  RevisionConflictError,
  SlidingWindowStreamCoordinator,
  type UtteranceSynthesizerPort,
} from "../src/modules/stream-coordinator/index.ts";
import { loadRegionConfigSet } from "../src/platform/config/config-loader.ts";
import { InMemoryServerDatabase } from "../src/platform/db/in-memory-db.ts";
import {
  computeAccountScopeHash,
  EnvelopeEncryptionService,
  LocalAesMasterKeyWrapper,
} from "../src/platform/kms/envelope-kms.ts";
import { InMemoryRedisAdapter } from "../src/platform/redis/client.ts";
import { SingleFlightCoordinator } from "../src/platform/redis/single-flight.ts";
import {
  DualDomainCacheRepository,
  InMemoryObjectStorage,
} from "../src/platform/storage/dual-domain-object-store.ts";

function createPlannedUtterances(count: number): PlannedStreamUtterance[] {
  const items: PlannedStreamUtterance[] = [];
  for (let i = 1; i <= count; i += 1) {
    const unitId = `u_${i}`;
    const authorId = `author_${i}`;
    const text = `Utterance number ${i} with clean factual discussion content.`;
    items.push({
      utteranceSeq: i,
      utteranceId: `utt_${i}`,
      chapterId: i <= 2 ? "ch_01" : "ch_02",
      chapterTitle: i <= 2 ? "Opening Discussion" : "Community Perspectives",
      utteranceKind: "SAME_LANG_VERBATIM",
      unitId,
      authorId,
      voiceSlot: i === 1 ? "HOST_PRIMARY" : "NETIZEN_SLOT_0",
      emotion: "NEUTRAL",
      pauseBeforeMs: 200,
      displayText: text,
      ttsText: text,
      textSha256: computeUnitHashV2({ unitId, authorId, cleanText: text }),
    });
  }
  return items;
}

function waitWithAbort(delayMs: number, signal?: AbortSignal): Promise<void> {
  if (delayMs <= 0) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, delayMs);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(new Error("SYNTH_ABORTED"));
      },
      { once: true },
    );
  });
}

async function createTestHarness(options?: {
  readonly regionCode?: RegionCode;
  readonly chargeSharedCacheHit?: boolean;
  readonly windowAheadSec?: number;
  readonly maxAheadUtterances?: number;
  readonly synthDelayMs?: number;
  readonly synthDurationMs?: number;
  readonly overrideSynthProviderId?: string;
  readonly overrideSynthModelId?: string;
}) {
  const regionCode: RegionCode = options?.regionCode ?? "CN-Region";
  const regionConfig = loadRegionConfigSet(regionCode);
  const quotasConfig = {
    ...regionConfig.quotas,
    charge_shared_cache_hit: options?.chargeSharedCacheHit ?? true,
  };
  const db = new InMemoryServerDatabase();
  const storage = new InMemoryObjectStorage();
  const redis = new InMemoryRedisAdapter();
  const singleFlight = new SingleFlightCoordinator({ redis, lockTtlMs: 5_000 });
  const masterKeyWrapper = new LocalAesMasterKeyWrapper({
    activeKmsKeyId: "test-kms-cn",
    masterKeysById: new Map([["test-kms-cn", crypto.randomBytes(32)]]),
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
      publicBucket: "pcr-public-cn",
      privateBucket: "pcr-private-cn",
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
    quotasConfig,
    priceVersion: "price-2026-11",
    rateVersion: "rate-2026-11",
  });

  let synthCallCount = 0;
  const synthesizedUnitIds: string[] = [];

  const synthesizer: UtteranceSynthesizerPort = {
    async synthesize(input) {
      if (input.signal?.aborted) {
        throw new Error("SYNTH_ABORTED");
      }
      await waitWithAbort(options?.synthDelayMs ?? 0, input.signal);
      if (input.signal?.aborted) {
        throw new Error("SYNTH_ABORTED");
      }
      synthCallCount += 1;
      synthesizedUnitIds.push(input.unitId);
      const audioBuffer = new Uint8Array(
        Buffer.from(`m4a:${input.unitId}:${input.resolvedVoiceId}`),
      );
      const audioSha256 = crypto.createHash("sha256").update(audioBuffer).digest("hex");
      const actualProviderId = options?.overrideSynthProviderId ?? input.providerId;
      const actualModelId = options?.overrideSynthModelId ?? input.modelId;
      const isFailover = actualProviderId !== input.providerId;
      return {
        audioBuffer,
        audioBytes: audioBuffer.byteLength,
        audioDurationMs: options?.synthDurationMs ?? 15_000,
        audioSha256,
        audioCodecProfile: "aac_lc_24k_mono_64k",
        contentType: "audio/mp4",
        providerId: actualProviderId,
        modelId: actualModelId,
        resolvedVoiceId: input.resolvedVoiceId,
        billedChars: input.billedChars,
        failoverFrom: isFailover ? input.providerId : null,
        failoverFromModelId: isFailover ? input.modelId : null,
      };
    },
  };

  const coordinator = new SlidingWindowStreamCoordinator({
    db,
    cacheRepo,
    quotaService,
    voicesConfig: regionConfig.voices,
    synthesizer,
    regionCode,
    windowAheadSec: options?.windowAheadSec ?? 35,
    maxAheadUtterances: options?.maxAheadUtterances ?? 3,
    resumeTtlSec: 3600,
  });

  const seedUser = async (userId: string, grantedMc: number | null): Promise<string> => {
    const nowDate = new Date();
    const accountScopeHash = computeAccountScopeHash(userId, "test-scope-salt");
    await db.withTransaction(async (tx) => {
      await tx.createUser({
        userId,
        homeRegion: regionCode,
        status: "ACTIVE",
        supportCode: `SUP-${userId}`,
        emailHash: null,
        emailEnc: null,
        createdAt: nowDate,
        erasedAt: null,
      });
      if (grantedMc !== null) {
        await tx.upsertQuotaBalance({
          userId,
          billingPeriodKey: "2026-11",
          tier: "FREE",
          rateVersion: "rate-2026-11",
          grantedMc,
          usedMc: 0,
          adjustmentMc: 0,
          updatedAt: nowDate,
        });
      }
    });
    return accountScopeHash;
  };

  return {
    db,
    cacheRepo,
    quotaService,
    coordinator,
    seedUser,
    getSynthCallCount: () => synthCallCount,
    getSynthesizedUnitIds: () => [...synthesizedUnitIds],
  };
}

async function collectEvents(stream: AsyncIterable<StreamEvent>): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  for await (const ev of stream) {
    events.push(ev);
  }
  return events;
}

describe("SlidingWindowStreamCoordinator dual limits, CAS versioning & backpressure", () => {
  it("pauses on maxAheadUtterances OR windowAheadSec, persists cursor, rejects stale epoch/revision with 409 and 0 TTS calls", async () => {
    const harness = await createTestHarness({
      windowAheadSec: 100,
      maxAheadUtterances: 2,
      synthDurationMs: 12_000,
    });
    const scopeHash = await harness.seedUser("user_win_1", 50_000);
    const plan = createPlannedUtterances(5);

    // Round 1: maxAheadUtterances=2 pauses after 2 utterances
    const round1 = await collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_window_0001",
        userId: "user_win_1",
        accountScopeHash: scopeHash,
        billingPeriodKey: "2026-11",
        postId: "post_001",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        utterances: plan,
      }),
    );

    const ready1 = round1.filter((e) => e.event === "utterance_ready");
    const paused1 = round1.find((e) => e.event === "window_paused");
    expect(ready1).toHaveLength(2);
    expect(paused1).toBeDefined();
    if (paused1?.event === "window_paused") {
      expect(paused1.emitted_utterance_count).toBe(2);
      expect(paused1.remaining_utterance_count).toBe(3);
      expect(paused1.resume_cursor.last_ack_utterance_seq).toBe(2);
      expect(paused1.resume_cursor.controller_epoch).toBe(1);
      expect(paused1.resume_cursor.demand_revision).toBe(1);
    }
    expect(harness.getSynthCallCount()).toBe(2);

    // Stale duplicate demandRevision (1 <= 1) MUST throw 409 REVISION_CONFLICT with 0 extra TTS calls
    await expect(
      collectEvents(
        harness.coordinator.streamWindow({
          ephemeralTaskId: "task_window_0001",
          userId: "user_win_1",
          accountScopeHash: scopeHash,
          billingPeriodKey: "2026-11",
          postId: "post_001",
          effectiveCacheDomain: "PUBLIC",
          detectedSourceLang: "zh-CN",
          effectiveTargetLang: "zh-CN",
          needTranslation: false,
          controllerEpoch: 1,
          demandRevision: 1,
          resumeCursor: paused1?.event === "window_paused" ? paused1.resume_cursor : undefined,
          utterances: plan,
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 409, errorCode: "REVISION_CONFLICT" });
    expect(harness.getSynthCallCount()).toBe(2);

    // Valid resume with demandRevision=2 synthesizes next 2 utterances (seq 3, 4)
    const round2 = await collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_window_0001",
        userId: "user_win_1",
        accountScopeHash: scopeHash,
        billingPeriodKey: "2026-11",
        postId: "post_001",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 2,
        resumeCursor: paused1?.event === "window_paused" ? paused1.resume_cursor : undefined,
        utterances: plan,
      }),
    );
    const ready2 = round2.filter((e) => e.event === "utterance_ready");
    expect(ready2).toHaveLength(2);
    expect(harness.getSynthCallCount()).toBe(4);

    // Stale controllerEpoch (1 < 2 after epoch 2 takeover) MUST reject with 409 and 0 TTS calls
    const round3 = await collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_window_0001",
        userId: "user_win_1",
        accountScopeHash: scopeHash,
        billingPeriodKey: "2026-11",
        postId: "post_001",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 2,
        demandRevision: 1,
        resumeCursor: {
          ephemeral_task_id: "task_window_0001",
          last_ack_utterance_seq: 4,
          controller_epoch: 1,
          demand_revision: 2,
        },
        utterances: plan,
      }),
    );
    expect(round3.filter((e) => e.event === "utterance_ready")).toHaveLength(1);
    expect(harness.getSynthCallCount()).toBe(5);

    await expect(
      collectEvents(
        harness.coordinator.streamWindow({
          ephemeralTaskId: "task_window_0001",
          userId: "user_win_1",
          accountScopeHash: scopeHash,
          billingPeriodKey: "2026-11",
          postId: "post_001",
          effectiveCacheDomain: "PUBLIC",
          detectedSourceLang: "zh-CN",
          effectiveTargetLang: "zh-CN",
          needTranslation: false,
          controllerEpoch: 1,
          demandRevision: 99,
          utterances: plan,
        }),
      ),
    ).rejects.toBeInstanceOf(RevisionConflictError);
    expect(harness.getSynthCallCount()).toBe(5);
  });

  it("pauses when cumulative synthesized audio duration reaches windowAheadSec", async () => {
    const harness = await createTestHarness({
      windowAheadSec: 25,
      maxAheadUtterances: 10,
      synthDurationMs: 15_000,
    });
    const scopeHash = await harness.seedUser("user_dur_1", 50_000);
    const plan = createPlannedUtterances(5);

    const events = await collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_duration_0001",
        userId: "user_dur_1",
        accountScopeHash: scopeHash,
        billingPeriodKey: "2026-11",
        postId: "post_dur",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        utterances: plan,
      }),
    );
    // 2 * 15_000 = 30_000 ms >= 25_000 ms -> stops at 2 utterances!
    expect(events.filter((e) => e.event === "utterance_ready")).toHaveLength(2);
    const paused = events.find((e) => e.event === "window_paused");
    expect(paused?.event).toBe("window_paused");
    if (paused?.event === "window_paused") {
      expect(paused.buffered_audio_sec).toBeGreaterThanOrEqual(25);
    }
    expect(harness.getSynthCallCount()).toBe(2);
  });

  it("locks cloudSynthesisTerminal on quota_exhausted_handover and replays only unacked events + handover with 0 TTS calls on reconnect", async () => {
    // Each utterance is ~60 chars -> ceil(60 * 8000 / 10000) = 48 mc.
    // Give user 60 mc -> utt 1 debits 48 (rem 12), utt 2 debits 48 (rem -36, exhausted!) -> handover for u_3, u_4
    const harness = await createTestHarness({
      windowAheadSec: 300,
      maxAheadUtterances: 10,
      synthDurationMs: 10_000,
    });
    const scopeHash = await harness.seedUser("user_quota_term", 60);
    const plan = createPlannedUtterances(4);

    const round1 = await collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_terminal_0001",
        userId: "user_quota_term",
        accountScopeHash: scopeHash,
        billingPeriodKey: "2026-11",
        postId: "post_term",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        utterances: plan,
      }),
    );

    expect(round1.filter((e) => e.event === "utterance_ready")).toHaveLength(2);
    const handover1 = round1.find((e) => e.event === "quota_exhausted_handover");
    expect(handover1?.event).toBe("quota_exhausted_handover");
    if (handover1?.event === "quota_exhausted_handover") {
      expect(handover1.remaining_mc).toBe(0);
      expect(handover1.completed_utterance_seq).toBe(2);
      expect(handover1.handover_units.map((u) => u.unit_id)).toEqual(["u_3", "u_4"]);
    }
    expect(harness.getSynthCallCount()).toBe(2);

    // Reconnect after client only acked utterance 1 -> replays utterance 2 + handover with ZERO new TTS/billing
    const reconnect = await collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_terminal_0001",
        userId: "user_quota_term",
        accountScopeHash: scopeHash,
        billingPeriodKey: "2026-11",
        postId: "post_term",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 2,
        resumeCursor: {
          ephemeral_task_id: "task_terminal_0001",
          last_ack_utterance_seq: 1,
          controller_epoch: 1,
          demand_revision: 1,
        },
        utterances: plan,
      }),
    );

    const replayedUtterances = reconnect.filter((e) => e.event === "utterance_ready");
    expect(replayedUtterances).toHaveLength(1);
    if (replayedUtterances[0]?.event === "utterance_ready") {
      expect(replayedUtterances[0].utterance_seq).toBe(2);
    }
    expect(reconnect.some((e) => e.event === "quota_exhausted_handover")).toBe(true);
    expect(harness.getSynthCallCount()).toBe(2);
  });

  it("aborts synthesis immediately via AbortSignal on client disconnect", async () => {
    const harness = await createTestHarness({
      windowAheadSec: 300,
      maxAheadUtterances: 10,
      synthDelayMs: 40,
      synthDurationMs: 10_000,
    });
    const scopeHash = await harness.seedUser("user_abort_1", 50_000);
    const plan = createPlannedUtterances(6);
    const controller = new AbortController();
    const emitted: StreamEvent[] = [];

    for await (const ev of harness.coordinator.streamWindow({
      ephemeralTaskId: "task_abort_0001",
      userId: "user_abort_1",
      accountScopeHash: scopeHash,
      billingPeriodKey: "2026-11",
      postId: "post_abort",
      effectiveCacheDomain: "PUBLIC",
      detectedSourceLang: "zh-CN",
      effectiveTargetLang: "zh-CN",
      needTranslation: false,
      controllerEpoch: 1,
      demandRevision: 1,
      utterances: plan,
      signal: controller.signal,
    })) {
      emitted.push(ev);
      if (ev.event === "utterance_ready") {
        controller.abort();
      }
    }

    expect(emitted.filter((e) => e.event === "utterance_ready")).toHaveLength(1);
    expect(harness.getSynthCallCount()).toBe(1);
  });

  it("honors startUnitId jump playback with 0 synthesis/billing for skipped prefix units and NEVER backfills prefix", async () => {
    const harness = await createTestHarness({
      windowAheadSec: 300,
      maxAheadUtterances: 10,
      synthDurationMs: 10_000,
    });
    const scopeHash = await harness.seedUser("user_jump_1", 50_000);
    const plan = createPlannedUtterances(5);

    const events = await collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_jump_0001",
        userId: "user_jump_1",
        accountScopeHash: scopeHash,
        billingPeriodKey: "2026-11",
        postId: "post_jump",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        startUnitId: "u_4",
        utterances: plan,
      }),
    );

    const readyUnits = events
      .filter((e) => e.event === "utterance_ready")
      .map((e) => (e.event === "utterance_ready" ? e.unit_id : null));
    expect(readyUnits).toEqual(["u_4", "u_5"]);
    expect(harness.getSynthesizedUnitIds()).toEqual(["u_4", "u_5"]);
    expect(harness.getSynthCallCount()).toBe(2);
    expect(events.some((e) => e.event === "chapter_open")).toBe(true);
  });

  it("integrates DualDomainCacheRepository cross-account PUBLIC hit with 0 TTS synthesis, 0 vendor cost, and speech millicredit debit", async () => {
    const harness = await createTestHarness({
      chargeSharedCacheHit: true,
      windowAheadSec: 300,
      maxAheadUtterances: 10,
      synthDurationMs: 10_000,
    });
    const scopeA = await harness.seedUser("user_cache_a", 50_000);
    const scopeB = await harness.seedUser("user_cache_b", 50_000);
    const plan = createPlannedUtterances(2);

    // User A cold run: synthesizes 2 utterances
    await collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_pub_user_a",
        userId: "user_cache_a",
        accountScopeHash: scopeA,
        billingPeriodKey: "2026-11",
        postId: "post_pub_shared",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        utterances: plan,
      }),
    );
    expect(harness.getSynthCallCount()).toBe(2);

    // User B hits User A's PUBLIC audio cache: 0 additional TTS calls, vendor costMicros=0, user B debited speech deltaMc > 0
    const userBEvents = await collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_pub_user_b",
        userId: "user_cache_b",
        accountScopeHash: scopeB,
        billingPeriodKey: "2026-11",
        postId: "post_pub_shared",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        utterances: plan,
      }),
    );
    expect(harness.getSynthCallCount()).toBe(2);

    const checkpointsB = userBEvents.filter((e) => e.event === "metering_checkpoint");
    expect(checkpointsB).toHaveLength(2);
    for (const cp of checkpointsB) {
      if (cp.event === "metering_checkpoint") {
        expect(cp.stage).toBe("cache_hit");
        expect(cp.delta_mc).toBeGreaterThan(0);
      }
    }

    const usageB = await harness.db.withTransaction((tx) =>
      tx.listVendorUsageByTask("task_pub_user_b"),
    );
    expect(usageB).toHaveLength(2);
    expect(usageB.every((row) => row.costMicros === 0 && row.savedCostMicros > 0)).toBe(true);
  });

  it("charges 0 delta_mc on cross-account PUBLIC cache hit when chargeSharedCacheHit is false", async () => {
    const harness = await createTestHarness({
      chargeSharedCacheHit: false,
      windowAheadSec: 300,
      maxAheadUtterances: 10,
      synthDurationMs: 10_000,
    });
    const scopeA = await harness.seedUser("user_free_hit_a", 50_000);
    const scopeB = await harness.seedUser("user_free_hit_b", 50_000);
    const plan = createPlannedUtterances(1);

    await collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_free_hit_a",
        userId: "user_free_hit_a",
        accountScopeHash: scopeA,
        billingPeriodKey: "2026-11",
        postId: "post_free_shared",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        utterances: plan,
      }),
    );

    const eventsB = await collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_free_hit_b",
        userId: "user_free_hit_b",
        accountScopeHash: scopeB,
        billingPeriodKey: "2026-11",
        postId: "post_free_shared",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        utterances: plan,
      }),
    );
    expect(harness.getSynthCallCount()).toBe(1);
    const cpB = eventsB.find((e) => e.event === "metering_checkpoint");
    expect(cpB?.event).toBe("metering_checkpoint");
    if (cpB?.event === "metering_checkpoint") {
      expect(cpB.stage).toBe("cache_hit");
      expect(cpB.delta_mc).toBe(0);
    }
  });

  it("charges Global-Region PER_1M_TOKENS cross-account PUBLIC cache hit with savedCostMicros > 0 and delta_mc > 0 (and 0 when toggle off)", async () => {
    const harnessOn = await createTestHarness({
      regionCode: "Global-Region",
      chargeSharedCacheHit: true,
      windowAheadSec: 300,
      maxAheadUtterances: 10,
      synthDurationMs: 12_000,
    });
    const scopeA = await harnessOn.seedUser("global_user_a", 50_000);
    const scopeB = await harnessOn.seedUser("global_user_b", 50_000);
    const plan = createPlannedUtterances(2);

    await collectEvents(
      harnessOn.coordinator.streamWindow({
        ephemeralTaskId: "task_global_a",
        userId: "global_user_a",
        accountScopeHash: scopeA,
        billingPeriodKey: "2026-11",
        postId: "post_global_pub",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "en-US",
        effectiveTargetLang: "en-US",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        utterances: plan,
      }),
    );
    expect(harnessOn.getSynthCallCount()).toBe(2);

    const eventsB = await collectEvents(
      harnessOn.coordinator.streamWindow({
        ephemeralTaskId: "task_global_b",
        userId: "global_user_b",
        accountScopeHash: scopeB,
        billingPeriodKey: "2026-11",
        postId: "post_global_pub",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "en-US",
        effectiveTargetLang: "en-US",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        utterances: plan,
      }),
    );
    expect(harnessOn.getSynthCallCount()).toBe(2);
    const cpsB = eventsB.filter((e) => e.event === "metering_checkpoint");
    expect(cpsB).toHaveLength(2);
    for (const cp of cpsB) {
      if (cp.event === "metering_checkpoint") {
        expect(cp.stage).toBe("cache_hit");
        expect(cp.delta_mc).toBeGreaterThan(0);
      }
    }
    const usageB = await harnessOn.db.withTransaction((tx) =>
      tx.listVendorUsageByTask("task_global_b"),
    );
    expect(usageB).toHaveLength(2);
    expect(usageB.every((row) => row.costMicros === 0 && row.savedCostMicros > 0)).toBe(true);

    // Verify Global-Region toggle off -> delta_mc === 0 while savedCostMicros > 0
    const harnessOff = await createTestHarness({
      regionCode: "Global-Region",
      chargeSharedCacheHit: false,
      windowAheadSec: 300,
      maxAheadUtterances: 10,
      synthDurationMs: 12_000,
    });
    const scopeOffA = await harnessOff.seedUser("global_off_a", 50_000);
    const scopeOffB = await harnessOff.seedUser("global_off_b", 50_000);
    await collectEvents(
      harnessOff.coordinator.streamWindow({
        ephemeralTaskId: "task_global_off_a",
        userId: "global_off_a",
        accountScopeHash: scopeOffA,
        billingPeriodKey: "2026-11",
        postId: "post_global_pub",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "en-US",
        effectiveTargetLang: "en-US",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        utterances: plan.slice(0, 1),
      }),
    );
    const eventsOffB = await collectEvents(
      harnessOff.coordinator.streamWindow({
        ephemeralTaskId: "task_global_off_b",
        userId: "global_off_b",
        accountScopeHash: scopeOffB,
        billingPeriodKey: "2026-11",
        postId: "post_global_pub",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "en-US",
        effectiveTargetLang: "en-US",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        utterances: plan.slice(0, 1),
      }),
    );
    const cpOff = eventsOffB.find((e) => e.event === "metering_checkpoint");
    expect(cpOff?.event).toBe("metering_checkpoint");
    if (cpOff?.event === "metering_checkpoint") {
      expect(cpOff.delta_mc).toBe(0);
    }
    const usageOffB = await harnessOff.db.withTransaction((tx) =>
      tx.listVendorUsageByTask("task_global_off_b"),
    );
    expect(usageOffB[0]?.costMicros).toBe(0);
    expect(usageOffB[0]?.savedCostMicros).toBeGreaterThan(0);
  });

  it("prevents preempted Epoch 1 abort from clobbering Epoch 2 DB state and stops gracefully on mid-synthesis external abort", async () => {
    const harness = await createTestHarness({
      windowAheadSec: 300,
      maxAheadUtterances: 10,
      synthDelayMs: 60,
      synthDurationMs: 10_000,
    });
    const scopeHash = await harness.seedUser("user_preempt_1", 50_000);
    const plan = createPlannedUtterances(3);

    // Start Epoch 1 (slow synthesis)
    const epoch1Promise = collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_preempt_001",
        userId: "user_preempt_1",
        accountScopeHash: scopeHash,
        billingPeriodKey: "2026-11",
        postId: "post_preempt",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        utterances: plan,
      }),
    );

    // Wait 15ms so Epoch 1 is mid-synthesis, then preempt with Epoch 2
    await new Promise<void>((resolve) => setTimeout(resolve, 15));
    const epoch2Promise = collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_preempt_001",
        userId: "user_preempt_1",
        accountScopeHash: scopeHash,
        billingPeriodKey: "2026-11",
        postId: "post_preempt",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 2,
        demandRevision: 1,
        utterances: plan,
      }),
    );

    const [epoch1Events, epoch2Events] = await Promise.all([epoch1Promise, epoch2Promise]);
    expect(epoch1Events.filter((e) => e.event === "utterance_ready")).toHaveLength(0);
    expect(epoch2Events.filter((e) => e.event === "utterance_ready")).toHaveLength(3);

    const savedSession = await harness.db.withTransaction((tx) =>
      tx.findStreamSession("task_preempt_001"),
    );
    expect(savedSession?.controllerEpoch).toBe(2);
    expect(savedSession?.demandRevision).toBe(1);
    expect(savedSession?.lastEmittedSeq).toBe(3);

    // Mid-synthesis external AbortSignal on uncached utterances stops gracefully without throwing unhandled error
    const uncachedPlan = createPlannedUtterances(3).map((item, i) => {
      const unitId = `u_mid_abort_${i + 1}`;
      const text = `Uncached mid-synthesis abort sentence ${i + 1}.`;
      return {
        ...item,
        unitId,
        displayText: text,
        ttsText: text,
        textSha256: computeUnitHashV2({ unitId, authorId: item.authorId, cleanText: text }),
      };
    });
    const extAbort = new AbortController();
    const abortTimer = setTimeout(() => extAbort.abort(), 15);
    try {
      const midAbortEvents = await collectEvents(
        harness.coordinator.streamWindow({
          ephemeralTaskId: "task_mid_abort_002",
          userId: "user_preempt_1",
          accountScopeHash: scopeHash,
          billingPeriodKey: "2026-11",
          postId: "post_mid_abort",
          effectiveCacheDomain: "PUBLIC",
          detectedSourceLang: "zh-CN",
          effectiveTargetLang: "zh-CN",
          needTranslation: false,
          controllerEpoch: 1,
          demandRevision: 1,
          utterances: uncachedPlan,
          signal: extAbort.signal,
        }),
      );
      expect(midAbortEvents.filter((e) => e.event === "utterance_ready")).toHaveLength(0);
    } finally {
      clearTimeout(abortTimer);
    }
  });

  it("allows 0-balance and balance-less users to complete all 3 sentences of official samples & cached same-account replay, while charging expired same-account replay", async () => {
    const harness = await createTestHarness({
      windowAheadSec: 300,
      maxAheadUtterances: 10,
      synthDurationMs: 10_000,
    });
    const scopeZero = await harness.seedUser("user_zero_bal", 0);
    const scopeNoRow = await harness.seedUser("user_no_bal_row", null);
    const scopeExpired = await harness.seedUser("user_expired_replay", 10_000);
    const plan = createPlannedUtterances(3);

    // (a) 0-balance user completes ALL 3 sentences of official sample with 0 handover
    const sampleZero = await collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_sample_zero",
        userId: "user_zero_bal",
        accountScopeHash: scopeZero,
        billingPeriodKey: "2026-11",
        postId: "post_official_sample",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        isOfficialSample: true,
        utterances: plan,
      }),
    );
    expect(sampleZero.filter((e) => e.event === "utterance_ready")).toHaveLength(3);
    expect(sampleZero.some((e) => e.event === "quota_exhausted_handover")).toBe(false);
    const sessionSampleZero = await harness.db.withTransaction((tx) =>
      tx.findStreamSession("task_sample_zero"),
    );
    expect(sessionSampleZero?.cloudSynthesisTerminal).toBe(false);

    // (a2) Account with NO quota_balances row completes ALL 3 sentences of official sample
    const sampleNoRow = await collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_sample_norow",
        userId: "user_no_bal_row",
        accountScopeHash: scopeNoRow,
        billingPeriodKey: "2026-11",
        postId: "post_official_sample",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        isOfficialSample: true,
        utterances: plan,
      }),
    );
    expect(sampleNoRow.filter((e) => e.event === "utterance_ready")).toHaveLength(3);
    expect(sampleNoRow.some((e) => e.event === "quota_exhausted_handover")).toBe(false);

    // (b) 0-balance user completes ALL 3 sentences of cached same-account replay (already warm in PUBLIC cache)
    const replayZero = await collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_replay_zero",
        userId: "user_zero_bal",
        accountScopeHash: scopeZero,
        billingPeriodKey: "2026-11",
        postId: "post_official_sample",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        isSameAccountReplay: true,
        utterances: plan,
      }),
    );
    expect(replayZero.filter((e) => e.event === "utterance_ready")).toHaveLength(3);
    expect(replayZero.some((e) => e.event === "quota_exhausted_handover")).toBe(false);

    // (c) Expired same-account replay (uncached fresh text -> stage="tts") charges normally!
    const freshPlan = createPlannedUtterances(1).map((item) => ({
      ...item,
      unitId: "u_expired_fresh_1",
      displayText: "Brand new uncached expired replay sentence.",
      ttsText: "Brand new uncached expired replay sentence.",
      textSha256: computeUnitHashV2({
        unitId: "u_expired_fresh_1",
        authorId: item.authorId,
        cleanText: "Brand new uncached expired replay sentence.",
      }),
    }));
    const expiredEvents = await collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_expired_replay",
        userId: "user_expired_replay",
        accountScopeHash: scopeExpired,
        billingPeriodKey: "2026-11",
        postId: "post_expired",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        isSameAccountReplay: true,
        utterances: freshPlan,
      }),
    );
    const expiredCp = expiredEvents.find((e) => e.event === "metering_checkpoint");
    expect(expiredCp?.event).toBe("metering_checkpoint");
    if (expiredCp?.event === "metering_checkpoint") {
      expect(expiredCp.stage).toBe("tts");
      expect(expiredCp.delta_mc).toBeGreaterThan(0);
    }
  });

  it("rejects mismatched resume_cursor.ephemeral_task_id with 409 REVISION_CONFLICT and preserves failover no-surcharge on backup PUBLIC cache hit", async () => {
    const harness = await createTestHarness({
      windowAheadSec: 300,
      maxAheadUtterances: 10,
      synthDurationMs: 10_000,
      overrideSynthProviderId: "volcengine",
      overrideSynthModelId: "seed-tts-1.0",
    });
    const scopeA = await harness.seedUser("user_hardening_a", 50_000);
    const scopeB = await harness.seedUser("user_hardening_b", 50_000);
    const plan = createPlannedUtterances(1);

    // Hardening 4: mismatched resume_cursor.ephemeral_task_id -> 409 REVISION_CONFLICT & 0 TTS
    await expect(
      collectEvents(
        harness.coordinator.streamWindow({
          ephemeralTaskId: "task_actual_001",
          userId: "user_hardening_a",
          accountScopeHash: scopeA,
          billingPeriodKey: "2026-11",
          postId: "post_mismatch",
          effectiveCacheDomain: "PUBLIC",
          detectedSourceLang: "zh-CN",
          effectiveTargetLang: "zh-CN",
          needTranslation: false,
          controllerEpoch: 1,
          demandRevision: 2,
          resumeCursor: {
            ephemeral_task_id: "task_DIFFERENT_999",
            last_ack_utterance_seq: 1,
            controller_epoch: 1,
            demand_revision: 1,
          },
          utterances: plan,
        }),
      ),
    ).rejects.toMatchObject({ statusCode: 409, errorCode: "REVISION_CONFLICT" });
    expect(harness.getSynthCallCount()).toBe(0);

    // Hardening 2: User A fails over to backup volcengine (12_000 mc/10k chars vs primary dashscope 8_000 mc/10k chars)
    const eventsA = await collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_failover_cache_a",
        userId: "user_hardening_a",
        accountScopeHash: scopeA,
        billingPeriodKey: "2026-11",
        postId: "post_failover_cache",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        utterances: plan,
      }),
    );
    const cpA = eventsA.find((e) => e.event === "metering_checkpoint");

    // User B hits the cached PUBLIC audio slice stored under backup provider volcengine -> MUST STILL cap delta_mc at primary dashscope rate!
    const eventsB = await collectEvents(
      harness.coordinator.streamWindow({
        ephemeralTaskId: "task_failover_cache_b",
        userId: "user_hardening_b",
        accountScopeHash: scopeB,
        billingPeriodKey: "2026-11",
        postId: "post_failover_cache",
        effectiveCacheDomain: "PUBLIC",
        detectedSourceLang: "zh-CN",
        effectiveTargetLang: "zh-CN",
        needTranslation: false,
        controllerEpoch: 1,
        demandRevision: 1,
        utterances: plan,
      }),
    );
    const cpB = eventsB.find((e) => e.event === "metering_checkpoint");
    expect(harness.getSynthCallCount()).toBe(1);
    expect(cpA?.event).toBe("metering_checkpoint");
    expect(cpB?.event).toBe("metering_checkpoint");
    if (cpA?.event === "metering_checkpoint" && cpB?.event === "metering_checkpoint") {
      expect(cpB.delta_mc).toBe(cpA.delta_mc);
    }
  });
});
