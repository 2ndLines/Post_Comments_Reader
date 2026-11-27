import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  MockTtsProvider,
  PersistentBillingTransactionStore,
  PersistentQuotaLedger,
  PersistentUserStore,
  computePublicAudioCacheKey,
  createSignedOrchestrateHeaders,
  processAppleBillingVerification,
  resolveStoreKitBillingConfig,
} from "../src/adapters/local";
import { mergeRuntimeParams } from "../src/domain/runtime-params";
import { computeUnitSha256 } from "../src/domain/sha256";
import { createBffRuntime } from "../src/index";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function parseSseEvents(sseText: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const line of sseText.split("\n")) {
    if (line.startsWith("data: ")) {
      events.push(JSON.parse(line.slice(6)) as Record<string, unknown>);
    }
  }
  return events;
}

function makeThreeUnitPayload(overrides?: Record<string, unknown>) {
  const mainText = "主帖正文用于验证续传终态锁与暖缓存跳播一致性。";
  const cmt1Text = "第一条评论用于测试中间章节与序号保留。";
  const cmt2Text = "第二条评论用于测试目标单元跳播与配额接力。";
  return {
    post_id: "post_consistency_01",
    source_domain: "www.reddit.com",
    client_cache_domain: "PUBLIC" as const,
    language_prefs: {
      target_lang: "zh-CN" as const,
      passthrough_langs: ["zh-CN" as const],
      per_post_override: "AUTO" as const,
    },
    director_prefs: {
      mode: "ROUNDTABLE" as const,
      density_tier: "STANDARD" as const,
      op_must_read: true,
      pitfall_boost: true,
      filter_low_info: true,
    },
    video_chapter: {
      has_video: false,
      video_chapter_mode: "NONE" as const,
      detected_audio_lang: null,
    },
    units: [
      {
        unit_id: "u_post_main",
        unit_kind: "POST_BODY" as const,
        author_id: "op_1",
        is_anonymous: false,
        parent_id: null,
        lineage_degraded: false,
        media_only_type: "NONE" as const,
        upvotes: 100,
        published_offset_hours: 0,
        clean_text: mainText,
        text_sha256: computeUnitSha256("u_post_main", "op_1", mainText),
      },
      {
        unit_id: "u_cmt_1",
        unit_kind: "COMMENT" as const,
        author_id: "user_a",
        is_anonymous: false,
        parent_id: "u_post_main",
        lineage_degraded: false,
        media_only_type: "NONE" as const,
        upvotes: 50,
        published_offset_hours: 1,
        clean_text: cmt1Text,
        text_sha256: computeUnitSha256("u_cmt_1", "user_a", cmt1Text),
      },
      {
        unit_id: "u_cmt_2",
        unit_kind: "COMMENT" as const,
        author_id: "user_b",
        is_anonymous: false,
        parent_id: "u_post_main",
        lineage_degraded: false,
        media_only_type: "NONE" as const,
        upvotes: 30,
        published_offset_hours: 2,
        clean_text: cmt2Text,
        text_sha256: computeUnitSha256("u_cmt_2", "user_b", cmt2Text),
      },
    ],
    ...overrides,
  };
}

function signEs256Jws(payloadObj: Record<string, unknown>, privateKey: crypto.KeyObject): string {
  const headerB64 = Buffer.from(JSON.stringify({ alg: "ES256", typ: "JWT" })).toString("base64url");
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj)).toString("base64url");
  const signingInput = Buffer.from(`${headerB64}.${payloadB64}`, "utf8");
  const sig = crypto.sign("sha256", signingInput, { key: privateKey, dsaEncoding: "ieee-p1363" });
  return `${headerB64}.${payloadB64}.${sig.toString("base64url")}`;
}

async function readUntilFirstUtteranceThenDrop(
  res: Response,
): Promise<Array<Record<string, unknown>>> {
  const reader = res.body?.getReader();
  if (!reader) {
    throw new Error("Missing response body");
  }
  const decoder = new TextDecoder();
  let accumulated = "";
  while (!parseSseEvents(accumulated).some((e) => e.event === "utterance_ready")) {
    const step = await reader.read();
    if (step.done) {
      break;
    }
    accumulated += decoder.decode(step.value, { stream: true });
  }
  await reader.cancel();
  return parseSseEvents(accumulated);
}

describe("P1 Quota-Exhausted Session Terminal Lock on Resume", () => {
  it("locks cloud synthesis permanently after quota_exhausted_handover and re-emits only handover on equal-seq & concurrent resumes with zero LLM/TTS calls", async () => {
    let orchestratorCalls = 0;
    let ttsCalls = 0;
    const runtime = createBffRuntime({
      deployRegion: "Global-Region",
      ttsFixedDurationMs: 2500,
      onOrchestratorCalled: () => {
        orchestratorCalls += 1;
      },
      onTtsCalled: () => {
        ttsCalls += 1;
      },
    });
    const uid = "usr_terminal_lock_1";
    await runtime.ports.quotaLedger.setRemainingQuotaMsForTest(uid, 4000, "FREE");

    const payload = makeThreeUnitPayload({
      post_id: "post_terminal_lock_1",
      source_domain: "www.zhihu.com",
      client_cache_domain: "PRIVATE",
    });
    const body1 = JSON.stringify(payload);
    const headers1 = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: body1,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "FREE",
    });
    const res1 = await runtime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
      method: "POST",
      headers: headers1,
      body: body1,
    });
    expect(res1.status).toBe(200);
    const events1 = parseSseEvents(await res1.text());
    const taskId = String(events1.find((e) => e.event === "session_meta")?.ephemeral_task_id ?? "");
    const handover1 = events1.find((e) => e.event === "quota_exhausted_handover") as
      | { completed_utterance_seq: number; handover_units: unknown[] }
      | undefined;
    expect(handover1).toBeDefined();
    expect(handover1?.completed_utterance_seq).toBe(2);

    const callsAfterExhaustion = { orchestratorCalls, ttsCalls };

    // Reconnect with last_ack_utterance_seq === completed_utterance_seq (2)
    const resumeBody = JSON.stringify({
      ...payload,
      resume_cursor: {
        ephemeral_task_id: taskId,
        last_ack_utterance_seq: handover1?.completed_utterance_seq ?? 2,
      },
    });
    const [rA, rB] = await Promise.all([
      (async () => {
        const hdr = await createSignedOrchestrateHeaders({
          method: "POST",
          path: "/v2/streams/orchestrate",
          regionCode: "Global-Region",
          bodyText: resumeBody,
          userId: uid,
          homeRegion: "Global-Region",
          subscriptionTier: "FREE",
        });
        return runtime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
          method: "POST",
          headers: hdr,
          body: resumeBody,
        });
      })(),
      (async () => {
        const hdr = await createSignedOrchestrateHeaders({
          method: "POST",
          path: "/v2/streams/orchestrate",
          regionCode: "Global-Region",
          bodyText: resumeBody,
          userId: uid,
          homeRegion: "Global-Region",
          subscriptionTier: "FREE",
        });
        return runtime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
          method: "POST",
          headers: hdr,
          body: resumeBody,
        });
      })(),
    ]);

    expect(rA.status).toBe(200);
    expect(rB.status).toBe(200);
    const eventsA = parseSseEvents(await rA.text());
    const eventsB = parseSseEvents(await rB.text());

    expect(eventsA.filter((e) => e.event === "utterance_ready")).toEqual([]);
    expect(eventsB.filter((e) => e.event === "utterance_ready")).toEqual([]);
    expect(eventsA.filter((e) => e.event === "quota_exhausted_handover")).toEqual([handover1]);
    expect(eventsB.filter((e) => e.event === "quota_exhausted_handover")).toEqual([handover1]);
    expect(orchestratorCalls).toBe(callsAfterExhaustion.orchestratorCalls);
    expect(ttsCalls).toBe(callsAfterExhaustion.ttsCalls);

    // Reconnect with last_ack_utterance_seq < completed_utterance_seq (1 < 2):
    // must deliver already-billed unacknowledged utterance (seq 2) + single handover_event with ZERO LLM/TTS calls!
    const behindResumeBody = JSON.stringify({
      ...payload,
      resume_cursor: {
        ephemeral_task_id: taskId,
        last_ack_utterance_seq: 1,
      },
    });
    const hdrBehind = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: behindResumeBody,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "FREE",
    });
    const rBehind = await runtime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
      method: "POST",
      headers: hdrBehind,
      body: behindResumeBody,
    });
    expect(rBehind.status).toBe(200);
    const eventsBehind = parseSseEvents(await rBehind.text());
    expect(
      eventsBehind.filter((e) => e.event === "utterance_ready").map((e) => e.utterance_seq),
    ).toEqual([2]);
    expect(eventsBehind.filter((e) => e.event === "quota_exhausted_handover")).toEqual([handover1]);
    expect(orchestratorCalls).toBe(callsAfterExhaustion.orchestratorCalls);
    expect(ttsCalls).toBe(callsAfterExhaustion.ttsCalls);
  });

  it("emits quota_exhausted_handover with zero TTS calls if balance is exhausted before resuming a dropped stream", async () => {
    let ttsCalls = 0;
    const runtime = createBffRuntime({
      deployRegion: "Global-Region",
      ttsFixedLatencyMs: 25,
      ttsFixedDurationMs: 1000,
      onTtsCalled: () => {
        ttsCalls += 1;
      },
    });
    const uid = "usr_mid_drop_exhaust";
    await runtime.ports.quotaLedger.setRemainingQuotaMsForTest(uid, 20_000, "FREE");

    const payload = makeThreeUnitPayload({
      post_id: "post_drop_exhaust",
      source_domain: "www.zhihu.com",
      client_cache_domain: "PRIVATE",
    });
    const body1 = JSON.stringify(payload);
    const hdr1 = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: body1,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "FREE",
    });
    const res1 = await runtime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
      method: "POST",
      headers: hdr1,
      body: body1,
    });
    const partial = await readUntilFirstUtteranceThenDrop(res1);
    const taskId = String(partial.find((e) => e.event === "session_meta")?.ephemeral_task_id ?? "");
    const ackSeq = Math.max(
      ...partial.filter((e) => e.event === "utterance_ready").map((e) => Number(e.utterance_seq)),
    );

    // Wait briefly for cancelled stream cleanup, then drain balance to 0 externally
    await new Promise((resolve) => setTimeout(resolve, 60));
    await runtime.ports.quotaLedger.setRemainingQuotaMsForTest(uid, 0, "FREE");
    const ttsCallsBeforeResume = ttsCalls;

    const resumeBody = JSON.stringify({
      ...payload,
      resume_cursor: { ephemeral_task_id: taskId, last_ack_utterance_seq: ackSeq },
    });
    const hdr2 = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: resumeBody,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "FREE",
    });
    const res2 = await runtime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
      method: "POST",
      headers: hdr2,
      body: resumeBody,
    });
    expect(res2.status).toBe(200);
    const resumedEvents = parseSseEvents(await res2.text());
    expect(resumedEvents.filter((e) => e.event === "utterance_ready")).toEqual([]);
    expect(resumedEvents.some((e) => e.event === "quota_exhausted_handover")).toBe(true);
    expect(ttsCalls).toBe(ttsCallsBeforeResume);
  });
});

describe("P1 Billing Period Auto-Refresh & Idempotent Grant", () => {
  it("refreshes Free calendar-month balance across billing periods, persists across restarts, and rejects duplicate StoreKit receipt grants", async () => {
    const dataDir = makeTempDir("pcr-billing-period-");
    const runtimeParams = mergeRuntimeParams();
    let nowMs = Date.UTC(2026, 10, 25, 12, 0, 0); // 2026-11-25
    const freeMonthlyMs = runtimeParams.commercial.q_free_standard_sec * 1000;
    const plusMonthlyMs = runtimeParams.commercial.q_plus_standard_sec * 1000;

    try {
      const ledger1 = new PersistentQuotaLedger(dataDir, runtimeParams, () => nowMs);
      const check1 = await ledger1.precheckAndIncrementDaily("usr_free_period", "FREE");
      expect(check1.allowed).toBe(true);
      await ledger1.deductSynthesizedDurationMs("usr_free_period", freeMonthlyMs);
      expect(await ledger1.getRemainingQuotaMs("usr_free_period", "FREE")).toBe(0);

      // Restart within same month (2026-11): remains 0, no premature refresh
      const ledger2 = new PersistentQuotaLedger(dataDir, runtimeParams, () => nowMs);
      expect(await ledger2.getRemainingQuotaMs("usr_free_period", "FREE")).toBe(0);
      const exhaustedSameMonth = await ledger2.precheckAndIncrementDaily("usr_free_period", "FREE");
      expect(exhaustedSameMonth.allowed).toBe(false);

      // Advance clock across month boundary -> 2026-12-01 -> auto-refreshes to full Free monthly balance!
      nowMs = Date.UTC(2026, 11, 1, 0, 5, 0);
      const ledger3 = new PersistentQuotaLedger(dataDir, runtimeParams, () => nowMs);
      expect(await ledger3.getRemainingQuotaMs("usr_free_period", "FREE")).toBe(freeMonthlyMs);
      await ledger3.deductSynthesizedDurationMs("usr_free_period", 5_000);
      expect(await ledger3.getRemainingQuotaMs("usr_free_period", "FREE")).toBe(
        freeMonthlyMs - 5_000,
      );

      // Restart again in 2026-12: idempotent grant prevents resetting already-spent balance
      const ledger4 = new PersistentQuotaLedger(dataDir, runtimeParams, () => nowMs);
      expect(await ledger4.getRemainingQuotaMs("usr_free_period", "FREE")).toBe(
        freeMonthlyMs - 5_000,
      );
      const rawDisk = fs.readFileSync(path.join(dataDir, "quota_ledger.json"), "utf8");
      expect(rawDisk).toContain('"billing_period_key": "2026-12"');

      // Paid StoreKit 2 subscription grant + spend + restart + replay + renewal across period
      const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", {
        namedCurve: "prime256v1",
      });
      const publicKeyPem = publicKey.export({ format: "pem", type: "spki" }).toString();
      const billingConfig = resolveStoreKitBillingConfig({
        enforceJwsSignature: true,
        pinnedPublicKeyPem: publicKeyPem,
        expectedBundleIds: ["com.pcr.app"],
      });
      const userStore = new PersistentUserStore(
        dataDir,
        ledger4,
        runtimeParams,
        undefined,
        undefined,
        () => nowMs,
      );
      const billingTxStore = new PersistentBillingTransactionStore(dataDir);
      const reg = await userStore.loginOrRegisterByVerifiedEmail({
        email: "paid-period@example.com",
        homeRegion: "Global-Region",
      });
      const paidUid = reg.account.account_id;
      const scopeHash = `scope_${paidUid}`;

      const tx1Jws = signEs256Jws(
        {
          transactionId: "tx_period_01",
          originalTransactionId: "orig_period_sub",
          bundleId: "com.pcr.app",
          productId: "com.pcr.global.plus.monthly",
          purchaseDate: nowMs - 1000,
          expiresDate: nowMs + 30 * 86_400_000,
        },
        privateKey,
      );
      const grant1 = await processAppleBillingVerification({
        userId: paidUid,
        accountScopeHash: scopeHash,
        body: { signed_transaction_jws: tx1Jws },
        billingConfig,
        billingTxStore,
        userStore,
        quotaLedger: ledger4,
        runtimeParams,
        nowEpochMs: () => nowMs,
        traceId: "trc_bill_1",
      });
      expect(grant1.ok).toBe(true);
      if (grant1.ok) {
        expect(grant1.value.idempotent_replay).toBe(false);
        expect(grant1.value.remaining_quota_ms).toBe(plusMonthlyMs);
      }

      // Spend 60s from period 1
      await ledger4.deductSynthesizedDurationMs(paidUid, 60_000);
      expect(await ledger4.getRemainingQuotaMs(paidUid, "PLUS")).toBe(plusMonthlyMs - 60_000);

      // Restart and replay tx_period_01 -> idempotent replay, ZERO double-grant!
      const ledger5 = new PersistentQuotaLedger(dataDir, runtimeParams, () => nowMs);
      const userStore5 = new PersistentUserStore(
        dataDir,
        ledger5,
        runtimeParams,
        undefined,
        undefined,
        () => nowMs,
      );
      const txStore5 = new PersistentBillingTransactionStore(dataDir);
      const replay1 = await processAppleBillingVerification({
        userId: paidUid,
        accountScopeHash: scopeHash,
        body: { signed_transaction_jws: tx1Jws },
        billingConfig,
        billingTxStore: txStore5,
        userStore: userStore5,
        quotaLedger: ledger5,
        runtimeParams,
        nowEpochMs: () => nowMs,
        traceId: "trc_bill_replay",
      });
      expect(replay1.ok).toBe(true);
      if (replay1.ok) {
        expect(replay1.value.idempotent_replay).toBe(true);
        expect(replay1.value.remaining_quota_ms).toBe(plusMonthlyMs - 60_000);
      }

      // Advance to next billing period & submit renewal tx_period_02 -> refreshes full PLUS balance
      nowMs += 31 * 86_400_000;
      const tx2Jws = signEs256Jws(
        {
          transactionId: "tx_period_02",
          originalTransactionId: "orig_period_sub",
          bundleId: "com.pcr.app",
          productId: "com.pcr.global.plus.monthly",
          purchaseDate: nowMs - 1000,
          expiresDate: nowMs + 30 * 86_400_000,
        },
        privateKey,
      );
      const grant2 = await processAppleBillingVerification({
        userId: paidUid,
        accountScopeHash: scopeHash,
        body: { signed_transaction_jws: tx2Jws },
        billingConfig,
        billingTxStore: txStore5,
        userStore: userStore5,
        quotaLedger: ledger5,
        runtimeParams,
        nowEpochMs: () => nowMs,
        traceId: "trc_bill_2",
      });
      expect(grant2.ok).toBe(true);
      if (grant2.ok) {
        expect(grant2.value.idempotent_replay).toBe(false);
        expect(grant2.value.remaining_quota_ms).toBe(plusMonthlyMs);
      }
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("migrates legacy v1 quota_ledger.json across month rollover and preserves deducted balance for StoreKit grants without expiresDate", async () => {
    const dataDir = makeTempDir("pcr-billing-edge-");
    const runtimeParams = mergeRuntimeParams();
    let nowMs = Date.UTC(2026, 10, 5, 10, 0, 0); // 2026-11-05
    const freeMonthlyMs = runtimeParams.commercial.q_free_standard_sec * 1000;
    const plusMonthlyMs = runtimeParams.commercial.q_plus_standard_sec * 1000;

    try {
      // (a) Seed legacy version: 1 quota_ledger.json with prior-month daily_date_key and 0 balance
      const legacyLedgerPayload = {
        version: 1,
        accounts: {
          usr_v1_exhausted: {
            remaining_quota_ms: 0,
            daily_date_key: "2026-10-15",
            daily_calls_used: 5,
          },
        },
        receipts: {},
      };
      fs.writeFileSync(
        path.join(dataDir, "quota_ledger.json"),
        JSON.stringify(legacyLedgerPayload, null, 2),
      );

      const ledger1 = new PersistentQuotaLedger(dataDir, runtimeParams, () => nowMs);
      expect(await ledger1.getRemainingQuotaMs("usr_v1_exhausted", "FREE")).toBe(freeMonthlyMs);
      await ledger1.deductSynthesizedDurationMs("usr_v1_exhausted", 12_000);
      const ledger1AfterRestart = new PersistentQuotaLedger(dataDir, runtimeParams, () => nowMs);
      expect(await ledger1AfterRestart.getRemainingQuotaMs("usr_v1_exhausted", "FREE")).toBe(
        freeMonthlyMs - 12_000,
      );

      // (b) StoreKit grant omitting expiresDate -> deduct partial quota -> re-query / cross-month / restart preserves deducted balance
      const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", {
        namedCurve: "prime256v1",
      });
      const publicKeyPem = publicKey.export({ format: "pem", type: "spki" }).toString();
      const billingConfig = resolveStoreKitBillingConfig({
        enforceJwsSignature: true,
        pinnedPublicKeyPem: publicKeyPem,
        expectedBundleIds: ["com.pcr.app"],
      });
      const userStore = new PersistentUserStore(
        dataDir,
        ledger1AfterRestart,
        runtimeParams,
        undefined,
        undefined,
        () => nowMs,
      );
      const billingTxStore = new PersistentBillingTransactionStore(dataDir);
      const reg = await userStore.loginOrRegisterByVerifiedEmail({
        email: "no-expiry-sub@example.com",
        homeRegion: "Global-Region",
      });
      const paidUid = reg.account.account_id;
      const scopeHash = `scope_${paidUid}`;

      const txNoExpJws = signEs256Jws(
        {
          transactionId: "tx_no_exp_01",
          originalTransactionId: "orig_no_exp_sub",
          bundleId: "com.pcr.app",
          productId: "com.pcr.global.plus.monthly",
          purchaseDate: nowMs - 1000,
        },
        privateKey,
      );
      const grant1 = await processAppleBillingVerification({
        userId: paidUid,
        accountScopeHash: scopeHash,
        body: { signed_transaction_jws: txNoExpJws },
        billingConfig,
        billingTxStore,
        userStore,
        quotaLedger: ledger1AfterRestart,
        runtimeParams,
        nowEpochMs: () => nowMs,
        traceId: "trc_no_exp_1",
      });
      expect(grant1.ok).toBe(true);
      if (grant1.ok) {
        expect(grant1.value.remaining_quota_ms).toBe(plusMonthlyMs);
      }

      // Consume 45s from granted period
      await ledger1AfterRestart.deductSynthesizedDurationMs(paidUid, 45_000);
      expect(await ledger1AfterRestart.getRemainingQuotaMs(paidUid, "PLUS")).toBe(
        plusMonthlyMs - 45_000,
      );

      // Re-query after crossing calendar month boundary AND restarting without a renewal receipt -> must NOT auto-reset!
      nowMs = Date.UTC(2026, 11, 2, 10, 0, 0); // 2026-12-02
      const ledger2 = new PersistentQuotaLedger(dataDir, runtimeParams, () => nowMs);
      expect(await ledger2.getRemainingQuotaMs(paidUid, "PLUS")).toBe(plusMonthlyMs - 45_000);
      const check2 = await ledger2.precheckAndIncrementDaily(paidUid, "PLUS");
      expect(check2.allowed).toBe(true);
      expect(check2.remainingQuotaMs).toBe(plusMonthlyMs - 45_000);

      // Verified renewal receipt DOES refresh the period cleanly
      const txRenewalJws = signEs256Jws(
        {
          transactionId: "tx_no_exp_02",
          originalTransactionId: "orig_no_exp_sub",
          bundleId: "com.pcr.app",
          productId: "com.pcr.global.plus.monthly",
          purchaseDate: nowMs - 500,
        },
        privateKey,
      );
      const userStore2 = new PersistentUserStore(
        dataDir,
        ledger2,
        runtimeParams,
        undefined,
        undefined,
        () => nowMs,
      );
      const txStore2 = new PersistentBillingTransactionStore(dataDir);
      const renewal = await processAppleBillingVerification({
        userId: paidUid,
        accountScopeHash: scopeHash,
        body: { signed_transaction_jws: txRenewalJws },
        billingConfig,
        billingTxStore: txStore2,
        userStore: userStore2,
        quotaLedger: ledger2,
        runtimeParams,
        nowEpochMs: () => nowMs,
        traceId: "trc_no_exp_2",
      });
      expect(renewal.ok).toBe(true);
      if (renewal.ok) {
        expect(renewal.value.idempotent_replay).toBe(false);
        expect(renewal.value.remaining_quota_ms).toBe(plusMonthlyMs);
      }
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("P2 Warm-Cache Jump Playback (start_unit_id) Consistency", () => {
  it("trims prior utterances on warm-cache jump while keeping session_meta, target chapter_open, original seq, zero debit, and handles missing target & zero balance", async () => {
    let ttsCalls = 0;
    const runtime = createBffRuntime({
      deployRegion: "Global-Region",
      ttsFixedDurationMs: 1000,
      onTtsCalled: () => {
        ttsCalls += 1;
      },
    });
    const uid = "usr_warm_jump_1";
    await runtime.ports.quotaLedger.setRemainingQuotaMsForTest(uid, 50_000, "PRO");

    const basePayload = makeThreeUnitPayload({
      post_id: "post_warm_jump_1",
      source_domain: "www.reddit.com",
      client_cache_domain: "PUBLIC",
    });

    // 1. Cold listen populates receipt + PUBLIC audio cache
    const coldBody = JSON.stringify(basePayload);
    const coldHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: coldBody,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const coldRes = await runtime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
      method: "POST",
      headers: coldHeaders,
      body: coldBody,
    });
    expect(coldRes.status).toBe(200);
    const coldEvents = parseSseEvents(await coldRes.text());
    const coldUtts = coldEvents.filter((e) => e.event === "utterance_ready");
    const targetUtt = coldUtts.find((u) => u.unit_id === "u_cmt_2");
    expect(targetUtt).toBeDefined();
    const targetSeq = Number(targetUtt?.utterance_seq);
    const targetChapterId = String(targetUtt?.chapter_id);
    const snapAfterCold = await runtime.ports.quotaLedger.inspectAccountForTest(uid);
    const ttsCallsAfterCold = ttsCalls;

    // 2. Warm-cache jump to u_cmt_2: trims prior utterances, keeps session_meta & target chapter_open & original seq & zero debit
    const warmJumpBody = JSON.stringify({ ...basePayload, start_unit_id: "u_cmt_2" });
    const warmJumpHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: warmJumpBody,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const warmJumpRes = await runtime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
      method: "POST",
      headers: warmJumpHeaders,
      body: warmJumpBody,
    });
    expect(warmJumpRes.status).toBe(200);
    const warmJumpEvents = parseSseEvents(await warmJumpRes.text());
    expect(warmJumpEvents[0]?.event).toBe("session_meta");
    const warmChapters = warmJumpEvents.filter((e) => e.event === "chapter_open");
    expect(warmChapters.some((ch) => ch.chapter_id === targetChapterId)).toBe(true);
    const warmUtts = warmJumpEvents.filter((e) => e.event === "utterance_ready");
    expect(warmUtts.map((u) => Number(u.utterance_seq))).toEqual([targetSeq]);
    expect(warmUtts[0]?.unit_id).toBe("u_cmt_2");
    expect(ttsCalls).toBe(ttsCallsAfterCold);

    const snapAfterWarm = await runtime.ports.quotaLedger.inspectAccountForTest(uid);
    expect(snapAfterWarm.remainingQuotaMs).toBe(snapAfterCold.remainingQuotaMs);
    expect(snapAfterWarm.dailyCallsUsed).toBe(snapAfterCold.dailyCallsUsed);

    // 3. Warm-cache jump with missing target unit falls back cleanly to full sequence
    const missingBody = JSON.stringify({ ...basePayload, start_unit_id: "u_nonexistent" });
    const missingHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: missingBody,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const missingRes = await runtime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
      method: "POST",
      headers: missingHeaders,
      body: missingBody,
    });
    expect(missingRes.status).toBe(200);
    const missingUtts = parseSseEvents(await missingRes.text()).filter(
      (e) => e.event === "utterance_ready",
    );
    expect(missingUtts.map((u) => Number(u.utterance_seq))).toEqual(
      coldUtts.map((u) => Number(u.utterance_seq)),
    );

    // 4. Zero balance warm-cache jump still succeeds with zero extra debit
    await runtime.ports.quotaLedger.setRemainingQuotaMsForTest(uid, 0, "PRO");
    const zeroJumpHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: warmJumpBody,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const zeroJumpRes = await runtime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
      method: "POST",
      headers: zeroJumpHeaders,
      body: warmJumpBody,
    });
    expect(zeroJumpRes.status).toBe(200);
    const zeroJumpEvents = parseSseEvents(await zeroJumpRes.text());
    expect(
      zeroJumpEvents
        .filter((e) => e.event === "utterance_ready")
        .map((u) => Number(u.utterance_seq)),
    ).toEqual([targetSeq]);
    const zeroCheckpoints = zeroJumpEvents.filter((e) => e.event === "metering_checkpoint");
    expect(zeroCheckpoints.every((cp) => cp.billed_standard_duration_ms === 0)).toBe(true);
    expect(ttsCalls).toBe(ttsCallsAfterCold);
  });
});

describe("P2 Public Audio Cache Key Bound to Resolved Provider & Voice ID", () => {
  it("binds pub_aud_v25_ cache key to resolved provider + voice ID, persists metadata, hits on identical config, and re-synthesizes when slot voice changes", async () => {
    const keyVoiceA = computePublicAudioCacheKey({
      ttsCleanText: "音色绑定缓存键校验",
      targetLang: "zh-CN",
      providerId: "vendor-openai",
      providerVoiceId: "alloy",
      emotion: "NEUTRAL",
      regionWatermarkProfile: "Global-Region:disclosure",
    });
    const keyVoiceB = computePublicAudioCacheKey({
      ttsCleanText: "音色绑定缓存键校验",
      targetLang: "zh-CN",
      providerId: "vendor-openai",
      providerVoiceId: "nova",
      emotion: "NEUTRAL",
      regionWatermarkProfile: "Global-Region:disclosure",
    });
    expect(keyVoiceA.startsWith("pub_aud_v25_")).toBe(true);
    expect(keyVoiceB.startsWith("pub_aud_v25_")).toBe(true);
    expect(keyVoiceA).not.toBe(keyVoiceB);

    const dataDir = makeTempDir("pcr-pub-voice-key-");
    try {
      const voiceMap: Record<string, string> = {
        HOST_PRIMARY: "voice_alloy_v1",
        OP_DEDICATED: "voice_onyx_v1",
      };
      const primaryProvider = new MockTtsProvider({
        name: "vendor-cloud-a",
        fixedDurationMs: 1000,
        voiceMap,
      });
      const runtime = createBffRuntime({
        deployRegion: "Global-Region",
        dataDir,
        primaryTtsProvider: primaryProvider,
        secondaryTtsProvider: new MockTtsProvider({
          name: "vendor-cloud-b",
          fixedDurationMs: 1000,
        }),
      });

      const payload = makeThreeUnitPayload({
        post_id: "post_voice_cache_1",
        source_domain: "www.reddit.com",
        client_cache_domain: "PUBLIC",
      });
      const bodyText = JSON.stringify(payload);

      // User 1 cold run with voice_alloy_v1 / voice_onyx_v1
      const hdr1 = await createSignedOrchestrateHeaders({
        method: "POST",
        path: "/v2/streams/orchestrate",
        regionCode: "Global-Region",
        bodyText,
        userId: "usr_voice_1",
        homeRegion: "Global-Region",
        subscriptionTier: "PRO",
      });
      const res1 = await runtime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
        method: "POST",
        headers: hdr1,
        body: bodyText,
      });
      expect(res1.status).toBe(200);
      const utts1 = parseSseEvents(await res1.text()).filter((e) => e.event === "utterance_ready");
      const opUtt1 = utts1.find((u) => u.unit_id === "u_post_main");
      const opStreamUrl1 = String(
        (opUtt1?.audio_descriptor as { stream_url?: string } | undefined)?.stream_url ?? "",
      );
      expect(opStreamUrl1).toContain("pub_aud_v25_");
      const callsAfterRun1 = primaryProvider.callCount;
      expect(callsAfterRun1).toBeGreaterThan(0);

      // Verify persisted metadata records real voice_used & provider_used (NOT abstract slot name OP_DEDICATED)
      const cacheKey1 = opStreamUrl1.split("/v2/streams/audio/public/")[1] ?? "";
      const meta1 = runtime.ports.audioCache.getPublicSliceMeta?.(cacheKey1);
      expect(meta1?.voiceUsed).toBe("voice_onyx_v1");
      expect(meta1?.providerUsed).toBe("vendor-cloud-a");

      // User 2 with IDENTICAL provider & voice config -> hits PUBLIC cache with ZERO new TTS calls
      const hdr2 = await createSignedOrchestrateHeaders({
        method: "POST",
        path: "/v2/streams/orchestrate",
        regionCode: "Global-Region",
        bodyText,
        userId: "usr_voice_2",
        homeRegion: "Global-Region",
        subscriptionTier: "PRO",
      });
      const res2 = await runtime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
        method: "POST",
        headers: hdr2,
        body: bodyText,
      });
      expect(res2.status).toBe(200);
      const utts2 = parseSseEvents(await res2.text()).filter((e) => e.event === "utterance_ready");
      const opUtt2 = utts2.find((u) => u.unit_id === "u_post_main");
      const opStreamUrl2 = String(
        (opUtt2?.audio_descriptor as { stream_url?: string } | undefined)?.stream_url ?? "",
      );
      expect(opStreamUrl2).toBe(opStreamUrl1);
      expect(primaryProvider.callCount).toBe(callsAfterRun1);

      // Change OP_DEDICATED bound voice -> forces fresh synthesis with a DIFFERENT pub_aud_v25_ cache key!
      voiceMap.OP_DEDICATED = "voice_nova_v2";
      const hdr3 = await createSignedOrchestrateHeaders({
        method: "POST",
        path: "/v2/streams/orchestrate",
        regionCode: "Global-Region",
        bodyText,
        userId: "usr_voice_3",
        homeRegion: "Global-Region",
        subscriptionTier: "PRO",
      });
      const res3 = await runtime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
        method: "POST",
        headers: hdr3,
        body: bodyText,
      });
      expect(res3.status).toBe(200);
      const utts3 = parseSseEvents(await res3.text()).filter((e) => e.event === "utterance_ready");
      const opUtt3 = utts3.find((u) => u.unit_id === "u_post_main");
      const opStreamUrl3 = String(
        (opUtt3?.audio_descriptor as { stream_url?: string } | undefined)?.stream_url ?? "",
      );
      expect(opStreamUrl3).toContain("pub_aud_v25_");
      expect(opStreamUrl3).not.toBe(opStreamUrl1);
      expect(primaryProvider.callCount).toBeGreaterThan(callsAfterRun1);

      const cacheKey3 = opStreamUrl3.split("/v2/streams/audio/public/")[1] ?? "";
      const meta3 = runtime.ports.audioCache.getPublicSliceMeta?.(cacheKey3);
      expect(meta3?.voiceUsed).toBe("voice_nova_v2");
      expect(meta3?.providerUsed).toBe("vendor-cloud-a");
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
