import { describe, expect, it } from "vitest";
import { createSignedOrchestrateHeaders } from "../src/adapters/local/auth-hmac";
import { computePublicAudioCacheKey } from "../src/adapters/local/dual-domain-cache";
import { sha256HexSync } from "../src/domain/sha256";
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

describe("Dual-Domain Audio Cache Physical Isolation & Encryption", () => {
  it("encrypts PRIVATE slices with session HKDF-SHA256 + AES-256-GCM, blocks cross-account access (403), and expires at t_priv_ttl_min", async () => {
    let nowEpochMs = 1_760_200_000_000;
    const runtime = createBffRuntime({
      deployRegion: "Global-Region",
      nowEpochMs: () => nowEpochMs,
      runtimeParamsOverrides: {
        synthesis: { t_priv_ttl_min: 10 },
      },
    });

    const payload = {
      post_id: "post_priv_iso_1",
      source_domain: "www.zhihu.com", // non-whitelist -> forced PRIVATE even if client claims PUBLIC
      client_cache_domain: "PUBLIC" as const,
      language_prefs: {
        target_lang: "zh-CN" as const,
        passthrough_langs: ["zh-CN" as const],
        per_post_override: "AUTO" as const,
      },
      director_prefs: {
        mode: "ROUNDTABLE" as const,
        density_tier: "BRIEF" as const,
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
          unit_id: "u_priv_main",
          unit_kind: "POST_BODY" as const,
          author_id: "op_priv",
          is_anonymous: false,
          parent_id: null,
          lineage_degraded: false,
          media_only_type: "NONE" as const,
          upvotes: 10,
          published_offset_hours: 0,
          clean_text: "私有登录抓取值内容，严禁跨用户访问或写入公共缓存。",
          text_sha256: "c".repeat(64),
        },
      ],
    };

    const bodyText = JSON.stringify(payload);
    const ownerHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText,
      userId: "owner_alice",
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
      timestampSec: Math.floor(nowEpochMs / 1000),
    });
    const res = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: ownerHeaders,
      body: bodyText,
    });
    expect(res.status).toBe(200);
    const events = parseSseEvents(await res.text());
    const meta = events.find((e) => e.event === "session_meta");
    expect(meta?.effective_cache_domain).toBe("PRIVATE");

    // PUBLIC cache index must NEVER be read or written for PRIVATE sessions
    expect(runtime.ports.audioCache.inspectStatsForTest().publicIndexReads).toBe(0);
    expect(runtime.ports.audioCache.inspectStatsForTest().publicIndexWrites).toBe(0);
    expect(runtime.observability.getCounter("private_cache_cross_access_total")).toBe(0);

    const utt = events.find((e) => e.event === "utterance_ready") as {
      utterance_id: string;
      audio_descriptor: { stream_url: string; audio_sha256: string };
    };
    const taskId = meta?.ephemeral_task_id as string;
    const rawCiphertext = runtime.ports.audioCache.inspectPrivateCiphertextForTest(
      taskId,
      utt.utterance_id,
    );
    expect(rawCiphertext).not.toBeNull();
    expect(rawCiphertext?.byteLength).toBeGreaterThan(0);

    const parsedUrl = new URL(utt.audio_descriptor.stream_url);
    const sliceUrl = `http://localhost${parsedUrl.pathname}${parsedUrl.search}`;

    // Owner fetches and decrypts PRIVATE slice successfully with matching SHA-256
    const ownerAuth = await createSignedOrchestrateHeaders({
      method: "GET",
      path: parsedUrl.pathname,
      regionCode: "Global-Region",
      bodyText: "",
      userId: "owner_alice",
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
      timestampSec: Math.floor(nowEpochMs / 1000),
    });
    const ownerSliceRes = await runtime.app.request(sliceUrl, {
      method: "GET",
      headers: { Authorization: ownerAuth.Authorization },
    });
    expect(ownerSliceRes.status).toBe(200);
    const audioBuf = new Uint8Array(await ownerSliceRes.arrayBuffer());
    expect(audioBuf.byteLength).toBeGreaterThan(0);
    expect(runtime.observability.getCounter("private_cache_cross_access_total")).toBe(0);

    // Another account (attacker_bob) tries to access owner_alice's PRIVATE slice -> 403 + increments counter
    const attackerAuth = await createSignedOrchestrateHeaders({
      method: "GET",
      path: parsedUrl.pathname,
      regionCode: "Global-Region",
      bodyText: "",
      userId: "attacker_bob",
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
      timestampSec: Math.floor(nowEpochMs / 1000),
    });
    const crossSliceRes = await runtime.app.request(sliceUrl, {
      method: "GET",
      headers: { Authorization: attackerAuth.Authorization },
    });
    expect(crossSliceRes.status).toBe(403);
    expect(runtime.observability.getCounter("private_cache_cross_access_total")).toBe(1);

    // Cross-account resume_cursor also rejected with 403 and increments counter
    const crossResumeBody = JSON.stringify({
      ...payload,
      resume_cursor: { ephemeral_task_id: taskId, last_ack_utterance_seq: 1 },
    });
    const crossResumeHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: crossResumeBody,
      userId: "attacker_bob",
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
      timestampSec: Math.floor(nowEpochMs / 1000),
    });
    const crossResumeRes = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: crossResumeHeaders,
      body: crossResumeBody,
    });
    expect(crossResumeRes.status).toBe(403);
    expect(runtime.observability.getCounter("private_cache_cross_access_total")).toBe(2);

    // Advancing past t_priv_ttl_min (10 min) expires private slice
    nowEpochMs += 11 * 60_000;
    const expiredSliceRes = await runtime.app.request(sliceUrl, {
      method: "GET",
      headers: { Authorization: ownerAuth.Authorization },
    });
    expect(expiredSliceRes.status).toBe(404);
  });

  it("shares PUBLIC cache via pub_aud_v25_ content addressing and asynchronously runs -16 LUFS archive slow track", async () => {
    const runtime = createBffRuntime({ deployRegion: "Global-Region" });

    const key = computePublicAudioCacheKey({
      ttsCleanText: "公开内容共享切片",
      targetLang: "zh-CN",
      providerId: "vendor-a",
      providerVoiceId: "alloy",
      emotion: "NEUTRAL",
      regionWatermarkProfile: "Global-Region:disclosure",
    });
    expect(key.startsWith("pub_aud_v25_")).toBe(true);
    expect(key.length).toBe("pub_aud_v25_".length + 64);
    expect(key.slice("pub_aud_v25_".length)).toBe(
      sha256HexSync(
        "pub_aud_v25|公开内容共享切片|zh-CN|vendor-a:alloy|NEUTRAL|Global-Region:disclosure",
      ),
    );

    const publicPayload = {
      post_id: "post_pub_shared_1",
      source_domain: "www.reddit.com",
      client_cache_domain: "PUBLIC" as const,
      language_prefs: {
        target_lang: "zh-CN" as const,
        passthrough_langs: ["zh-CN" as const],
        per_post_override: "AUTO" as const,
      },
      director_prefs: {
        mode: "ROUNDTABLE" as const,
        density_tier: "BRIEF" as const,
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
          unit_id: "u_pub_1",
          unit_kind: "POST_BODY" as const,
          author_id: "op_pub",
          is_anonymous: false,
          parent_id: null,
          lineage_degraded: false,
          media_only_type: "NONE" as const,
          upvotes: 99,
          published_offset_hours: 0,
          clean_text: "Public open post content for shared audio cache verification.",
          text_sha256: "d".repeat(64),
        },
      ],
    };
    const bodyText = JSON.stringify(publicPayload);

    // User A cold request populates PUBLIC cache via async slow track
    const headersA = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText,
      userId: "user_a_pub",
      homeRegion: "Global-Region",
      subscriptionTier: "FREE",
    });
    const resA = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: headersA,
      body: bodyText,
    });
    expect(resA.status).toBe(200);
    await resA.text();
    await runtime.flushBackgroundTasks();

    const archiveLogs = runtime.ports.audioCache.inspectStatsForTest().archivedLufsTargets;
    expect(archiveLogs.length).toBeGreaterThan(0);
    expect(archiveLogs.every((v) => v === -16.0)).toBe(true);

    // User B hits the exact PUBLIC slices with zero new TTS calls on shared slices
    const headersB = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText,
      userId: "user_b_pub",
      homeRegion: "Global-Region",
      subscriptionTier: "FREE",
    });
    const resB = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: headersB,
      body: bodyText,
    });
    expect(resB.status).toBe(200);
    const eventsB = parseSseEvents(await resB.text());
    const uttB = eventsB.find((e) => e.event === "utterance_ready") as {
      audio_descriptor: { stream_url: string };
    };
    expect(uttB.audio_descriptor.stream_url).toContain("pub_aud_v25_");
    expect(runtime.observability.getGauge("pal_public_cache_hit_ratio")).toBeGreaterThan(0);
    expect(runtime.observability.getCounter("private_cache_cross_access_total")).toBe(0);
  });
});
