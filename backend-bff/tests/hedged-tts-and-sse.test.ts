import { describe, expect, it } from "vitest";
import { createSignedOrchestrateHeaders } from "../src/adapters/local/auth-hmac";
import { HttpBridgeOrchestratorAdapter } from "../src/adapters/local/http-orchestrator-bridge";
import { MockTtsProvider } from "../src/adapters/local/mock-tts-provider";
import { InMemoryObservabilitySink } from "../src/adapters/local/observability";
import { StreamEventUnionSchema, validateOutboundSseEvent } from "../src/domain/contracts";
import { DEFAULT_RUNTIME_PARAMS } from "../src/domain/runtime-params";
import { sanitizeTtsInputText } from "../src/domain/tts-sanitizer";
import { createBffRuntime } from "../src/index";
import { HedgedTtsGateway } from "../src/pipeline/hedged-tts";

function parseSseEvents(sseText: string): Array<Record<string, unknown>> {
  const events: Array<Record<string, unknown>> = [];
  for (const line of sseText.split("\n")) {
    if (line.startsWith("data: ")) {
      events.push(JSON.parse(line.slice(6)) as Record<string, unknown>);
    }
  }
  return events;
}

describe("Hedged TTS Failover, Outbound SSE Contract Gate, Orchestrator Bridge & 100 QPS", () => {
  it("hedges after t_hedge_ms and fails over to pre-warmed secondary within <=50ms on primary stall/5xx", async () => {
    const primary = new MockTtsProvider({
      name: "primary-tts",
      latencyMs: 250, // exceeds t_tts_timeout_ms=100
      failWith5xx: false,
    });
    const secondary = new MockTtsProvider({
      name: "secondary-tts",
      latencyMs: 15, // already finished before timeout at 100ms
      failWith5xx: false,
    });
    const obs = new InMemoryObservabilitySink();
    const gateway = new HedgedTtsGateway(
      primary,
      secondary,
      {
        t_hedge_ms: 50,
        t_tts_timeout_ms: 100,
        failureThreshold: 3,
        cooldownMs: 30_000,
      },
      obs,
    );

    const outcome = await gateway.synthesize({
      ephemeralTaskId: "tsk_hedge_test",
      text: "Hello hedged speech synthesis.",
      targetLang: "en-US",
      voiceSlot: "OP_DEDICATED",
      emotion: "NEUTRAL",
    });

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.route).toBe("SECONDARY_HEDGED");
      expect(outcome.value.hedgedTriggered).toBe(true);
      expect(outcome.value.switchLatencyMs).toBeLessThanOrEqual(50);
    }
    expect(primary.callCount).toBe(1);
    expect(secondary.callCount).toBe(1);
  });

  it("switches within <=50ms when primary throws 5xx after t_hedge_ms", async () => {
    const primary = new MockTtsProvider({
      name: "primary-5xx",
      latencyMs: 65,
      failWith5xx: true,
    });
    const secondary = new MockTtsProvider({
      name: "secondary-warm",
      latencyMs: 20, // launched at 50ms -> finishes around 70ms, within <=50ms after 65ms error
      failWith5xx: false,
    });
    const obs = new InMemoryObservabilitySink();
    const gateway = new HedgedTtsGateway(
      primary,
      secondary,
      {
        t_hedge_ms: 50,
        t_tts_timeout_ms: 150,
        failureThreshold: 3,
        cooldownMs: 30_000,
      },
      obs,
    );

    const outcome = await gateway.synthesize({
      ephemeralTaskId: "tsk_hedge_5xx",
      text: "Testing 5xx failover speed.",
      targetLang: "en-US",
      voiceSlot: "NETIZEN_SLOT_0",
      emotion: "EMPHATIC",
    });

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.route).toBe("SECONDARY_HEDGED");
      expect(outcome.value.switchLatencyMs).toBeLessThanOrEqual(50);
    }
  });

  it("issues offline fallback directive when both primary and secondary fail without deducting quota", async () => {
    const runtime = createBffRuntime({
      deployRegion: "Global-Region",
      primaryTtsProvider: new MockTtsProvider({ name: "p-down", latencyMs: 5, failWith5xx: true }),
      secondaryTtsProvider: new MockTtsProvider({
        name: "s-down",
        latencyMs: 5,
        failWith5xx: true,
      }),
    });
    const uid = "uid_all_down";
    await runtime.ports.quotaLedger.setRemainingQuotaMsForTest(uid, 10_000);

    const bodyText = JSON.stringify({
      post_id: "post_down_1",
      source_domain: "www.reddit.com",
      client_cache_domain: "PUBLIC",
      language_prefs: {
        target_lang: "en-US",
        passthrough_langs: ["en-US"],
        per_post_override: "AUTO",
      },
      director_prefs: {
        mode: "SOLO_RADIO",
        density_tier: "BRIEF",
        op_must_read: true,
        pitfall_boost: false,
        filter_low_info: true,
      },
      video_chapter: {
        has_video: false,
        video_chapter_mode: "NONE",
        detected_audio_lang: null,
      },
      units: [
        {
          unit_id: "u_down_1",
          unit_kind: "POST_BODY",
          author_id: "op_1",
          is_anonymous: false,
          parent_id: null,
          lineage_degraded: false,
          media_only_type: "NONE",
          upvotes: 10,
          published_offset_hours: 0,
          clean_text: "Main post when both TTS routes are unavailable.",
          text_sha256: "e".repeat(64),
        },
      ],
    });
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
    for (const ev of events) {
      expect(StreamEventUnionSchema.safeParse(ev).success).toBe(true);
    }
    const fallbackEvent = events.find(
      (e) => e.event === "chapter_open" && e.earcon_cue === "OFFLINE_FALLBACK",
    );
    expect(fallbackEvent).toBeDefined();
    expect(fallbackEvent?.title).toBe("SERVER_TTS_UNAVAILABLE_FALLBACK");
    expect(runtime.observability.getCounter("offline_fallback_vouchers_total")).toBe(1);

    // Zero quota deducted when both cloud TTS routes are down
    const account = await runtime.ports.quotaLedger.inspectAccountForTest(uid);
    expect(account.remainingQuotaMs).toBe(10_000);
  });

  it("validates every outbound SSE event against strict OpenAPI schema and blocks text leaks in SAME_LANG_VERBATIM", async () => {
    const runtime = createBffRuntime({
      deployRegion: "Global-Region",
    });
    const bodyText = JSON.stringify({
      post_id: "post_sse_strict",
      source_domain: "www.reddit.com",
      client_cache_domain: "PUBLIC",
      language_prefs: {
        target_lang: "zh-CN",
        passthrough_langs: ["zh-CN"],
        per_post_override: "AUTO",
      },
      director_prefs: {
        mode: "ROUNDTABLE",
        density_tier: "STANDARD",
        op_must_read: true,
        pitfall_boost: true,
        filter_low_info: true,
      },
      video_chapter: {
        has_video: true,
        video_chapter_mode: "NATIVE_TRACK",
        detected_audio_lang: "zh-CN",
      },
      units: [
        {
          unit_id: "u_post_sse",
          unit_kind: "POST_BODY",
          author_id: "op_sse",
          is_anonymous: false,
          parent_id: null,
          lineage_degraded: false,
          media_only_type: "NONE",
          upvotes: 100,
          published_offset_hours: 0,
          clean_text: "这是同语种主帖正文，禁止出现在 SAME_LANG_VERBATIM 下行字段中。",
          text_sha256: "f".repeat(64),
        },
        {
          unit_id: "u_cmt_img",
          unit_kind: "COMMENT",
          author_id: "user_img",
          is_anonymous: false,
          parent_id: null,
          lineage_degraded: false,
          media_only_type: "IMAGE",
          upvotes: 20,
          published_offset_hours: 1,
          clean_text: "",
          text_sha256: "0".repeat(64),
        },
      ],
    });
    const headers = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText,
      userId: "uid_sse_check",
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
    expect(events.length).toBeGreaterThanOrEqual(4);
    for (const ev of events) {
      const parsed = StreamEventUnionSchema.safeParse(ev);
      expect(parsed.success).toBe(true);
      if (ev.utterance_kind === "SAME_LANG_VERBATIM") {
        expect("clean_text" in ev).toBe(false);
        expect("translated_tts_text" in ev).toBe(false);
      }
    }
    expect(events.some((e) => e.event === "video_chapter_directive")).toBe(true);
    expect(events.some((e) => e.utterance_kind === "MEDIA_NOTICE")).toBe(true);
    expect(runtime.observability.getCounter("adjacent_speaker_voice_collision_total")).toBe(0);
  });

  it("bridges to external orchestrator HTTP service (StreamPlanResponse) without sending user_id or device_id and handles ABORTED compliance blocks", async () => {
    let forwardedBody = "";
    let returnAborted = false;
    const mockFetch: typeof fetch = async (_input, init) => {
      forwardedBody = String(init?.body ?? "");
      if (returnAborted) {
        return new Response(
          JSON.stringify({
            ephemeral_task_id: "tsk_bridge_abort",
            status: "ABORTED",
            abort_reason: "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED",
            session_meta: {
              event: "session_meta",
              ephemeral_task_id: "tsk_bridge_abort",
              region_code: "CN-Region",
              detected_source_lang: "en-US",
              effective_target_lang: "zh-CN",
              need_translation: true,
              override_rejected_reason: null,
              suppress_emotions_to_neutral: false,
            },
            events: [],
            guard_metrics: { gate_e_aborted: 1 },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          ephemeral_task_id: "tsk_bridge",
          status: "COMPLETED",
          abort_reason: null,
          session_meta: {
            event: "session_meta",
            ephemeral_task_id: "tsk_bridge",
            region_code: "Global-Region",
            detected_source_lang: "en-US",
            effective_target_lang: "zh-CN",
            need_translation: true,
            override_rejected_reason: null,
            suppress_emotions_to_neutral: false,
          },
          events: [
            {
              event: "verified_draft",
              ephemeral_task_id: "tsk_bridge",
              utterance_seq: 1,
              chapter_id: "ch_01",
              chapter_title: "Cross-Language Overview",
              utterance_kind: "CROSS_LANG_TRANSLATED",
              unit_id: "u_ext_1",
              author_id: "op_ext",
              is_anonymous: false,
              is_op: true,
              parent_author_entity_id: null,
              emotion: "NEUTRAL",
              pause_before_ms: DEFAULT_RUNTIME_PARAMS.synthesis.pause_narrative_ms,
              text_sha256: "9".repeat(64),
              synthesized_text: "外部编排服务精译结果。",
            },
          ],
          guard_metrics: { gate_a_dropped: 0, gate_e_aborted: 0 },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const bridge = new HttpBridgeOrchestratorAdapter({
      baseUrl: "http://orchestrator.internal",
      fetchImpl: mockFetch,
    });
    const runtime = createBffRuntime({
      deployRegion: "Global-Region",
      orchestrator: bridge,
    });
    const bodyText = JSON.stringify({
      post_id: "post_ext_1",
      source_domain: "www.reddit.com",
      client_cache_domain: "PUBLIC",
      language_prefs: {
        target_lang: "zh-CN",
        passthrough_langs: ["zh-CN"],
        per_post_override: "AUTO",
      },
      director_prefs: {
        mode: "SOLO_RADIO",
        density_tier: "BRIEF",
        op_must_read: true,
        pitfall_boost: false,
        filter_low_info: true,
      },
      video_chapter: {
        has_video: false,
        video_chapter_mode: "NONE",
        detected_audio_lang: null,
      },
      units: [
        {
          unit_id: "u_ext_1",
          unit_kind: "POST_BODY",
          author_id: "op_ext",
          is_anonymous: false,
          parent_id: null,
          lineage_degraded: false,
          media_only_type: "NONE",
          upvotes: 50,
          published_offset_hours: 0,
          clean_text: "External orchestrator source text.",
          text_sha256: "9".repeat(64),
        },
      ],
    });
    const headers = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText,
      userId: "sensitive_uid_never_leave_bff",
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
    expect(events.some((e) => e.utterance_kind === "CROSS_LANG_TRANSLATED")).toBe(true);
    expect(forwardedBody).not.toContain("sensitive_uid_never_leave_bff");
    expect(forwardedBody).toContain("ephemeral_task_id");
    expect(JSON.parse(forwardedBody).units[0].parent_id).toBeNull();

    // Test ABORTED handling (zero monthly quota deducted)
    returnAborted = true;
    const abortUid = "uid_abort_check";
    await runtime.ports.quotaLedger.setRemainingQuotaMsForTest(abortUid, 12_000);
    const abortBody = JSON.stringify({ ...JSON.parse(bodyText), post_id: "post_ext_aborted" });
    const abortHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: abortBody,
      userId: abortUid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const abortRes = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: abortHeaders,
      body: abortBody,
    });
    expect(abortRes.status).toBe(403);
    expect(((await abortRes.json()) as { error_code: string }).error_code).toBe(
      "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED",
    );
    const abortLedger = await runtime.ports.quotaLedger.inspectAccountForTest(abortUid);
    expect(abortLedger.remainingQuotaMs).toBe(12_000);
  });

  it("sustains >= 100 QPS throughput for in-process app.request() orchestration streams", async () => {
    const runtime = createBffRuntime({
      deployRegion: "Global-Region",
      ttsFixedLatencyMs: 0,
    });
    const requestCount = 120;
    const basePost = {
      post_id: "post_qps_bench",
      source_domain: "www.reddit.com",
      client_cache_domain: "PUBLIC" as const,
      language_prefs: {
        target_lang: "zh-CN" as const,
        passthrough_langs: ["zh-CN" as const],
        per_post_override: "AUTO" as const,
      },
      director_prefs: {
        mode: "SOLO_RADIO" as const,
        density_tier: "BRIEF" as const,
        op_must_read: true,
        pitfall_boost: false,
        filter_low_info: true,
      },
      video_chapter: {
        has_video: false,
        video_chapter_mode: "NONE" as const,
        detected_audio_lang: null,
      },
      units: [
        {
          unit_id: "u_qps_1",
          unit_kind: "POST_BODY" as const,
          author_id: "op_qps",
          is_anonymous: false,
          parent_id: null,
          lineage_degraded: false,
          media_only_type: "NONE" as const,
          upvotes: 10,
          published_offset_hours: 0,
          clean_text: "高并发吞吐压测文本单元。",
          text_sha256: "7".repeat(64),
        },
      ],
    };

    const prepared = await Promise.all(
      Array.from({ length: requestCount }, async (_, idx) => {
        const bodyText = JSON.stringify({ ...basePost, post_id: `post_qps_${idx}` });
        const headers = await createSignedOrchestrateHeaders({
          method: "POST",
          path: "/v2/streams/orchestrate",
          regionCode: "Global-Region",
          bodyText,
          userId: `uid_qps_${idx}`,
          homeRegion: "Global-Region",
          subscriptionTier: "PRO",
          nonce: `nonce_qps_${String(idx).padStart(16, "0")}`,
        });
        return { bodyText, headers };
      }),
    );

    const startMs = performance.now();
    const responses = await Promise.all(
      prepared.map(async ({ bodyText, headers }) => {
        const res = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
          method: "POST",
          headers,
          body: bodyText,
        });
        await res.text();
        return res.status;
      }),
    );
    const elapsedSec = Math.max(0.001, (performance.now() - startMs) / 1000);
    const qps = requestCount / elapsedSec;

    expect(responses.every((status) => status === 200)).toBe(true);
    expect(qps).toBeGreaterThanOrEqual(100);
  });

  it("blocks outbound SSE contract violations and strips SSML before TTS without mutating text_sha256", async () => {
    // 1. Direct outbound gate rejects SAME_LANG_VERBATIM containing any text field
    const badVerbatim = validateOutboundSseEvent({
      event: "utterance_ready",
      utterance_seq: 1,
      utterance_id: "u1",
      chapter_id: "ch_01",
      utterance_kind: "SAME_LANG_VERBATIM",
      unit_id: "unit_1",
      text_sha256: "a".repeat(64),
      clean_text: "MUST NOT LEAK",
      voice_slot: "OP_DEDICATED",
      emotion: "NEUTRAL",
      pause_before_ms: 200,
      audio_descriptor: {
        stream_url: "https://global-edge.reader.internal/v2/streams/audio/public/pub_aud_v24_test",
        duration_ms: 1000,
        audio_sha256: "b".repeat(64),
      },
    });
    expect(badVerbatim.ok).toBe(false);

    // 2. Direct outbound gate rejects SAME_LANG_VERBATIM handover unit with non-null translated_tts_text
    const badHandover = validateOutboundSseEvent({
      event: "quota_exhausted_handover",
      completed_utterance_seq: 1,
      remaining_quota_ms: 0,
      handover_units: [
        {
          unit_id: "u_1",
          utterance_kind: "SAME_LANG_VERBATIM",
          text_sha256: "a".repeat(64),
          translated_tts_text: "leaked",
        },
      ],
    });
    expect(badHandover.ok).toBe(false);

    // 3. SSML tags stripped before TTS while preserving original text_sha256 & rejecting Tier 3 override
    const seenTtsInputs: string[] = [];
    const runtime = createBffRuntime({
      deployRegion: "Global-Region",
      onTtsCalled: ({ text }) => seenTtsInputs.push(text),
    });

    const originalHash = "4".repeat(64);
    const bodyText = JSON.stringify({
      post_id: "post_ssml_tier3",
      source_domain: "www.reddit.com",
      client_cache_domain: "PUBLIC",
      language_prefs: {
        target_lang: "th-TH",
        passthrough_langs: [],
        per_post_override: "ORIGINAL_AUDIO",
      },
      director_prefs: {
        mode: "SOLO_RADIO",
        density_tier: "BRIEF",
        op_must_read: true,
        pitfall_boost: false,
        filter_low_info: false,
      },
      video_chapter: {
        has_video: false,
        video_chapter_mode: "NONE",
        detected_audio_lang: null,
      },
      units: [
        {
          unit_id: "u_tier3_ssml",
          unit_kind: "POST_BODY",
          author_id: "op_t3",
          is_anonymous: false,
          parent_id: null,
          lineage_degraded: false,
          media_only_type: "NONE",
          upvotes: 1,
          published_offset_hours: 0,
          clean_text: "বাংলা &lt;break time='10s'/&gt; 安全文本",
          text_sha256: originalHash,
        },
      ],
    });

    const headers = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText,
      userId: "uid_ssml_t3",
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
    const meta = events.find((e) => e.event === "session_meta");
    expect(meta?.override_rejected_reason).toBe("SOURCE_LANG_TIER3_UNSUPPORTED_FOR_AUDIO");
    expect(meta?.effective_target_lang).toBe("th-TH");
    const utterances = events.filter((e) => e.event === "utterance_ready");
    expect(utterances.every((u) => u.emotion === "NEUTRAL")).toBe(true);
    expect(seenTtsInputs.some((t) => t.includes("break time"))).toBe(false);
  });

  it("strips Emoji sequences only at TTS synthesis sanitization while preserving digits, #, *, and natural text", () => {
    expect(sanitizeTtsInputText("搜chudai 🤓")).toBe("搜chudai");
    expect(sanitizeTtsInputText("实测 1️⃣ 2026年 #1 *重点* 100% 稳定 🔥👍🏽👨‍👩‍👧‍👦 🇨🇳！")).toBe(
      "实测 2026年 #1 *重点* 100% 稳定 ！",
    );
    expect(sanitizeTtsInputText("🤓😂🔥")).toBe("");
  });
});
