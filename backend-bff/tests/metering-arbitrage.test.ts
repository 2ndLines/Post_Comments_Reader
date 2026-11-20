import { describe, expect, it } from "vitest";
import { createSignedOrchestrateHeaders } from "../src/adapters/local/auth-hmac";
import { createBffRuntime } from "../src/index";

function parseSseEvents(sseText: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const line of sseText.split("\n")) {
    if (line.startsWith("data: ")) {
      events.push(JSON.parse(line.slice(6)) as Record<string, unknown>);
    }
  }
  return events;
}

const makePayload = (overrides?: Record<string, unknown>) => ({
  post_id: "post_meter_01",
  source_domain: "www.zhihu.com",
  client_cache_domain: "PRIVATE" as const,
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
      clean_text: "主帖正文第一段内容，用于测试计量状态机。",
      text_sha256: "1".repeat(64),
    },
    {
      unit_id: "u_cmt_1",
      unit_kind: "COMMENT" as const,
      author_id: "user_a",
      is_anonymous: false,
      parent_id: null,
      lineage_degraded: false,
      media_only_type: "NONE" as const,
      upvotes: 50,
      published_offset_hours: 1,
      clean_text: "第一条高赞评论内容，用于测试分段扣费。",
      text_sha256: "2".repeat(64),
    },
    {
      unit_id: "u_cmt_2",
      unit_kind: "COMMENT" as const,
      author_id: "user_b",
      is_anonymous: false,
      parent_id: null,
      lineage_degraded: false,
      media_only_type: "NONE" as const,
      upvotes: 30,
      published_offset_hours: 2,
      clean_text: "第二条评论内容，配额耗尽后应通过接力信令交由端侧离线朗读。",
      text_sha256: "3".repeat(64),
    },
  ],
  ...overrides,
});

describe("Anti-Arbitrage Metering, Resume Cursor & GDPR Cascade Erasure", () => {
  it("enforces daily FUP limit (429 DAILY_FUP_EXCEEDED) and start-of-stream quota=0 (402 QUOTA_EXHAUSTED)", async () => {
    const runtime = createBffRuntime({
      deployRegion: "Global-Region",
      runtimeParamsOverrides: {
        commercial: { r_daily_fup: 2 },
      },
    });
    const uid = "uid_fup_limit";

    // Two distinct posts consume the 2 daily FUP calls
    for (let i = 1; i <= 2; i++) {
      const bodyText = JSON.stringify(makePayload({ post_id: `post_fup_${i}` }));
      const headers = await createSignedOrchestrateHeaders({
        method: "POST",
        path: "/v2/streams/orchestrate",
        regionCode: "Global-Region",
        bodyText,
        userId: uid,
        homeRegion: "Global-Region",
        subscriptionTier: "PRO",
      });
      const res = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
        method: "POST",
        headers,
        body: bodyText,
      });
      expect(res.status).toBe(200);
      await res.text();
    }

    // 3rd distinct post triggers 429 DAILY_FUP_EXCEEDED
    const body3 = JSON.stringify(makePayload({ post_id: "post_fup_3" }));
    const headers3 = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: body3,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const res3 = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: headers3,
      body: body3,
    });
    expect(res3.status).toBe(429);
    expect(((await res3.json()) as { error_code: string }).error_code).toBe("DAILY_FUP_EXCEEDED");

    // Separate user with 0 remaining monthly quota gets 402 QUOTA_EXHAUSTED
    const zeroUid = "uid_zero_quota";
    await runtime.ports.quotaLedger.setRemainingQuotaMsForTest(zeroUid, 0);
    const bodyZero = JSON.stringify(makePayload({ post_id: "post_zero_1" }));
    const headersZero = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: bodyZero,
      userId: zeroUid,
      homeRegion: "Global-Region",
      subscriptionTier: "FREE",
    });
    const resZero = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: headersZero,
      body: bodyZero,
    });
    expect(resZero.status).toBe(402);
    expect(((await resZero.json()) as { error_code: string }).error_code).toBe("QUOTA_EXHAUSTED");
  });

  it("deducts 1.0x duration per utterance and emits quota_exhausted_handover (with null text on SAME_LANG_VERBATIM) when exhausted mid-stream", async () => {
    const runtime = createBffRuntime({
      deployRegion: "Global-Region",
      ttsFixedDurationMs: 2500,
    });
    const uid = "uid_mid_exhaust";
    // Enough for 2 utterances (~5000ms), exhausts on 2nd utterance (host + post = 2 utterances, leaving cmt_1 & cmt_2 for handover)
    await runtime.ports.quotaLedger.setRemainingQuotaMsForTest(uid, 4000);

    const bodyText = JSON.stringify(makePayload());
    const headers = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "FREE",
    });
    const res = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers,
      body: bodyText,
    });
    expect(res.status).toBe(200);
    const events = parseSseEvents(await res.text());

    const utterances = events.filter((e) => e.event === "utterance_ready");
    const checkpoints = events.filter((e) => e.event === "metering_checkpoint");
    const handovers = events.filter((e) => e.event === "quota_exhausted_handover");

    // Started at 4000ms, each utterance is 2500ms -> 1st leaves 1500ms, 2nd brings it to 0ms, then handover
    expect(utterances.length).toBe(2);
    expect(checkpoints.length).toBe(2);
    expect(checkpoints[1]?.billed_standard_duration_ms).toBe(5000);
    expect(checkpoints[1]?.remaining_quota_ms).toBe(0);

    expect(handovers.length).toBe(1);
    const handover = handovers[0] as {
      completed_utterance_seq: number;
      remaining_quota_ms: number;
      handover_units: Array<{
        unit_id: string;
        utterance_kind: string;
        text_sha256: string;
        translated_tts_text: string | null;
      }>;
    };
    expect(handover.completed_utterance_seq).toBe(2);
    expect(handover.remaining_quota_ms).toBe(0);
    expect(handover.handover_units.length).toBeGreaterThanOrEqual(2);
    for (const hu of handover.handover_units) {
      if (hu.utterance_kind === "SAME_LANG_VERBATIM") {
        expect(hu.translated_tts_text).toBeNull();
      }
    }
  });

  it("prevents re-synthesis arbitrage: exempts relisten ONLY while slices live, and bills again after PRIVATE shred or prefs/lang change", async () => {
    let nowEpochMs = 1_760_100_000_000;
    let ttsCalls = 0;
    const runtime = createBffRuntime({
      deployRegion: "Global-Region",
      nowEpochMs: () => nowEpochMs,
      ttsFixedDurationMs: 2000,
      onTtsCalled: () => {
        ttsCalls += 1;
      },
    });
    const uid = "uid_relisten_check";
    await runtime.ports.quotaLedger.setRemainingQuotaMsForTest(uid, 50_000);

    const payload = makePayload({ source_domain: "www.zhihu.com", client_cache_domain: "PRIVATE" });
    const bodyText = JSON.stringify(payload);

    // 1. Initial listen -> consumes FUP (1) and deducts quota
    const headers1 = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
      timestampSec: Math.floor(nowEpochMs / 1000),
    });
    const res1 = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: headers1,
      body: bodyText,
    });
    expect(res1.status).toBe(200);
    const events1 = parseSseEvents(await res1.text());
    const task1 = events1.find((e) => e.event === "session_meta")?.ephemeral_task_id as string;
    const snapshotAfterFirst = await runtime.ports.quotaLedger.inspectAccountForTest(uid);
    expect(snapshotAfterFirst.dailyCallsUsed).toBe(1);
    const remainingAfterFirst = snapshotAfterFirst.remainingQuotaMs;
    expect(remainingAfterFirst).toBeLessThan(50_000);
    const initialTtsCalls = ttsCalls;
    expect(initialTtsCalls).toBeGreaterThan(0);

    // 2. Relisten within t_priv_ttl_min while PRIVATE slices are still alive -> ZERO FUP increment, ZERO extra quota deduction
    nowEpochMs += 60_000; // +1 min
    const headers2 = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
      timestampSec: Math.floor(nowEpochMs / 1000),
    });
    const res2 = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: headers2,
      body: bodyText,
    });
    expect(res2.status).toBe(200);
    await res2.text();
    const snapshotAfterRelisten = await runtime.ports.quotaLedger.inspectAccountForTest(uid);
    expect(snapshotAfterRelisten.dailyCallsUsed).toBe(1);
    expect(snapshotAfterRelisten.remainingQuotaMs).toBe(remainingAfterFirst);
    expect(ttsCalls).toBe(initialTtsCalls);

    // 3. Complete/shred PRIVATE slices -> subsequent listen MUST re-synthesize and charge FUP + 1.0x quota!
    const completeHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: `/v2/streams/${task1}/complete`,
      regionCode: "Global-Region",
      bodyText: "",
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
      timestampSec: Math.floor(nowEpochMs / 1000),
    });
    const completeRes = await runtime.app.request(`http://localhost/v2/streams/${task1}/complete`, {
      method: "POST",
      headers: completeHeaders,
    });
    expect(completeRes.status).toBe(200);

    const headers3 = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
      timestampSec: Math.floor(nowEpochMs / 1000),
    });
    const res3 = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: headers3,
      body: bodyText,
    });
    expect(res3.status).toBe(200);
    await res3.text();
    const snapshotAfterResynth = await runtime.ports.quotaLedger.inspectAccountForTest(uid);
    expect(snapshotAfterResynth.dailyCallsUsed).toBe(2);
    expect(snapshotAfterResynth.remainingQuotaMs).toBeLessThan(remainingAfterFirst);
    expect(ttsCalls).toBeGreaterThan(initialTtsCalls);

    // 4. Changing director_prefs triggers a new BillingReceiptKey and bills again
    const changedBody = JSON.stringify(
      makePayload({
        source_domain: "www.zhihu.com",
        client_cache_domain: "PRIVATE",
        director_prefs: {
          mode: "RAPID_FIRE",
          density_tier: "BRIEF",
          op_must_read: false,
          pitfall_boost: false,
          filter_low_info: true,
        },
      }),
    );
    const headers4 = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: changedBody,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
      timestampSec: Math.floor(nowEpochMs / 1000),
    });
    const res4 = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: headers4,
      body: changedBody,
    });
    expect(res4.status).toBe(200);
    await res4.text();
    const snapshotAfterPrefsChange = await runtime.ports.quotaLedger.inspectAccountForTest(uid);
    expect(snapshotAfterPrefsChange.dailyCallsUsed).toBe(3);

    // 5. Reject any client-side refund/offline-waiver route
    const refundRes = await runtime.app.request("http://localhost/v2/metering/refund", {
      method: "POST",
      body: "{}",
    });
    expect(refundRes.status).toBe(404);
  });

  it("resumes seamlessly from last_ack_utterance_seq + 1 without re-running orchestrator or deducting FUP", async () => {
    let orchestratorCalls = 0;
    const runtime = createBffRuntime({
      deployRegion: "Global-Region",
      onOrchestratorCalled: () => {
        orchestratorCalls += 1;
      },
    });
    const uid = "uid_resume_1";

    const initialBody = JSON.stringify(makePayload());
    const headers1 = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: initialBody,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const res1 = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: headers1,
      body: initialBody,
    });
    expect(res1.status).toBe(200);
    const events1 = parseSseEvents(await res1.text());
    const taskId = events1.find((e) => e.event === "session_meta")?.ephemeral_task_id as string;
    const utterances1 = events1.filter((e) => e.event === "utterance_ready");
    expect(utterances1.length).toBeGreaterThanOrEqual(3);
    expect(orchestratorCalls).toBe(1);

    const ledgerBeforeResume = await runtime.ports.quotaLedger.inspectAccountForTest(uid);

    // Reconnect with resume_cursor last_ack_utterance_seq = 2
    const resumeBody = JSON.stringify(
      makePayload({
        resume_cursor: {
          ephemeral_task_id: taskId,
          last_ack_utterance_seq: 2,
        },
      }),
    );
    const headers2 = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: resumeBody,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const res2 = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: headers2,
      body: resumeBody,
    });
    expect(res2.status).toBe(200);
    const events2 = parseSseEvents(await res2.text());
    const resumedUtterances = events2.filter((e) => e.event === "utterance_ready");

    expect(resumedUtterances.length).toBe(utterances1.length - 2);
    expect(resumedUtterances[0]?.utterance_seq).toBe(3);
    expect(orchestratorCalls).toBe(1);

    const ledgerAfterResume = await runtime.ports.quotaLedger.inspectAccountForTest(uid);
    expect(ledgerAfterResume.dailyCallsUsed).toBe(ledgerBeforeResume.dailyCallsUsed);
    expect(ledgerAfterResume.remainingQuotaMs).toBe(ledgerBeforeResume.remainingQuotaMs);
  });

  it("performs synchronous GDPR cascade erasure across ledger, active sessions, and private encryption keys", async () => {
    const runtime = createBffRuntime({ deployRegion: "Global-Region" });
    const uid = "uid_gdpr_wipe";
    const bodyText = JSON.stringify(makePayload());
    const headers = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const res = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers,
      body: bodyText,
    });
    expect(res.status).toBe(200);
    const events = parseSseEvents(await res.text());
    const taskId = events.find((e) => e.event === "session_meta")?.ephemeral_task_id as string;
    const firstUtt = events.find((e) => e.event === "utterance_ready") as {
      audio_descriptor: { stream_url: string };
    };
    const slicePath =
      new URL(firstUtt.audio_descriptor.stream_url).pathname +
      new URL(firstUtt.audio_descriptor.stream_url).search;

    // Trigger GDPR account erasure
    const deleteHeaders = await createSignedOrchestrateHeaders({
      method: "DELETE",
      path: "/v2/account/erasure",
      regionCode: "Global-Region",
      bodyText: "",
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const deleteRes = await runtime.app.request("http://localhost/v2/account/erasure", {
      method: "DELETE",
      headers: deleteHeaders,
    });
    expect(deleteRes.status).toBe(200);
    const deleteJson = (await deleteRes.json()) as {
      erased: boolean;
      wiped_sessions: number;
      wiped_private_slices: number;
    };
    expect(deleteJson.erased).toBe(true);
    expect(deleteJson.wiped_sessions).toBeGreaterThanOrEqual(1);
    expect(deleteJson.wiped_private_slices).toBeGreaterThanOrEqual(1);

    // Ledger receipts and private slices / resume cursor must all be gone
    const postEraseSnapshot = await runtime.ports.quotaLedger.inspectAccountForTest(uid);
    expect(postEraseSnapshot.receiptCount).toBe(0);

    const sliceFetchHeaders = await createSignedOrchestrateHeaders({
      method: "GET",
      path: new URL(firstUtt.audio_descriptor.stream_url).pathname,
      regionCode: "Global-Region",
      bodyText: "",
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const sliceRes = await runtime.app.request(`http://localhost${slicePath}`, {
      method: "GET",
      headers: { Authorization: sliceFetchHeaders.Authorization },
    });
    expect(sliceRes.status).toBe(404);

    const resumeBody = JSON.stringify(
      makePayload({ resume_cursor: { ephemeral_task_id: taskId, last_ack_utterance_seq: 1 } }),
    );
    const resumeHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: resumeBody,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const resumeRes = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: resumeHeaders,
      body: resumeBody,
    });
    expect(resumeRes.status).toBe(410);
  });

  it("stops billing un-synthesized chunks on client abort and continues remaining units via resume_cursor", async () => {
    let orchestratorCalls = 0;
    const runtime = createBffRuntime({
      deployRegion: "Global-Region",
      ttsFixedLatencyMs: 25,
      ttsFixedDurationMs: 2000,
      onOrchestratorCalled: () => {
        orchestratorCalls += 1;
      },
    });
    const uid = "uid_mid_cancel";
    await runtime.ports.quotaLedger.setRemainingQuotaMsForTest(uid, 30_000);

    const bodyText = JSON.stringify(makePayload());
    const headers1 = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const res1 = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: headers1,
      body: bodyText,
    });
    expect(res1.status).toBe(200);

    const reader = res1.body?.getReader();
    expect(reader).toBeDefined();
    let collectedText = "";
    let taskId = "";
    const decoder = new TextDecoder();
    while (reader) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      collectedText += decoder.decode(value, { stream: true });
      const parsed = parseSseEvents(collectedText);
      const meta = parsed.find((e) => e.event === "session_meta");
      if (meta && typeof meta.ephemeral_task_id === "string") {
        taskId = meta.ephemeral_task_id;
      }
      const utterances = parsed.filter((e) => e.event === "utterance_ready");
      if (utterances.length >= 1) {
        await reader.cancel();
        break;
      }
    }
    expect(taskId.length).toBeGreaterThan(0);
    // Wait briefly so the cancelled stream loop finishes persisting state
    await new Promise((r) => setTimeout(r, 40));

    const ledgerMid = await runtime.ports.quotaLedger.inspectAccountForTest(uid);
    expect(ledgerMid.dailyCallsUsed).toBe(1);
    expect(ledgerMid.remainingQuotaMs).toBeGreaterThan(22_000);
    expect(orchestratorCalls).toBe(1);

    // Resume from last_ack_utterance_seq = 1
    const resumeBody = JSON.stringify(
      makePayload({ resume_cursor: { ephemeral_task_id: taskId, last_ack_utterance_seq: 1 } }),
    );
    const resumeHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: resumeBody,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const res2 = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: resumeHeaders,
      body: resumeBody,
    });
    expect(res2.status).toBe(200);
    const events2 = parseSseEvents(await res2.text());
    const resumedUtterances = events2.filter((e) => e.event === "utterance_ready");
    expect(resumedUtterances.length).toBe(3);
    expect(resumedUtterances[0]?.utterance_seq).toBe(2);
    expect(orchestratorCalls).toBe(1);

    const ledgerEnd = await runtime.ports.quotaLedger.inspectAccountForTest(uid);
    expect(ledgerEnd.dailyCallsUsed).toBe(1);
    expect(ledgerEnd.remainingQuotaMs).toBe(30_000 - 4 * 2000);
  });

  it("never drops an utterance when client cancels mid-flight during async TTS synthesis", async () => {
    let ttsStartedCount = 0;
    let cancelPromiseResolve: (() => void) | null = null;
    const secondTtsStarted = new Promise<void>((resolve) => {
      cancelPromiseResolve = resolve;
    });

    const runtime = createBffRuntime({
      deployRegion: "Global-Region",
      ttsFixedLatencyMs: 35,
      ttsFixedDurationMs: 2000,
      onTtsCalled: () => {
        ttsStartedCount += 1;
        if (ttsStartedCount === 2 && cancelPromiseResolve) {
          cancelPromiseResolve();
        }
      },
    });
    const uid = "uid_inflight_cancel";
    await runtime.ports.quotaLedger.setRemainingQuotaMsForTest(uid, 30_000);

    const bodyText = JSON.stringify(makePayload());
    const headers1 = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const res1 = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: headers1,
      body: bodyText,
    });
    expect(res1.status).toBe(200);

    const reader = res1.body?.getReader();
    expect(reader).toBeDefined();
    let collectedText = "";
    let taskId = "";
    const decoder = new TextDecoder();
    while (reader) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      collectedText += decoder.decode(value, { stream: true });
      const parsed = parseSseEvents(collectedText);
      const meta = parsed.find((e) => e.event === "session_meta");
      if (meta && typeof meta.ephemeral_task_id === "string") {
        taskId = meta.ephemeral_task_id;
      }
      if (parsed.filter((e) => e.event === "utterance_ready").length >= 1) {
        // Wait until TTS #2 is actively in-flight, then cancel mid-synthesis
        await secondTtsStarted;
        await reader.cancel();
        break;
      }
    }

    // Wait for in-flight TTS #2 to settle and session state to persist
    await new Promise((r) => setTimeout(r, 60));

    const ledgerMid = await runtime.ports.quotaLedger.inspectAccountForTest(uid);
    expect(ledgerMid.remainingQuotaMs).toBe(30_000 - 2000);

    const resumeBody = JSON.stringify(
      makePayload({ resume_cursor: { ephemeral_task_id: taskId, last_ack_utterance_seq: 1 } }),
    );
    const resumeHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: resumeBody,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const res2 = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: resumeHeaders,
      body: resumeBody,
    });
    expect(res2.status).toBe(200);
    const events2 = parseSseEvents(await res2.text());
    const seqs2 = events2.filter((e) => e.event === "utterance_ready").map((e) => e.utterance_seq);
    expect(seqs2).toEqual([2, 3, 4]);

    const ledgerEnd = await runtime.ports.quotaLedger.inspectAccountForTest(uid);
    expect(ledgerEnd.dailyCallsUsed).toBe(1);
    expect(ledgerEnd.remainingQuotaMs).toBe(30_000 - 4 * 2000);
  });
});
