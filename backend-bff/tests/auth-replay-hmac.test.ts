import { describe, expect, it } from "vitest";
import { createSignedOrchestrateHeaders } from "../src/adapters/local/auth-hmac";
import { createBffRuntime } from "../src/index";

const samplePayload = {
  post_id: "post_auth_01",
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
      unit_id: "u_post_1",
      unit_kind: "POST_BODY" as const,
      author_id: "author_op_secret_id",
      is_anonymous: false,
      parent_id: null,
      lineage_degraded: false,
      media_only_type: "NONE" as const,
      upvotes: 42,
      published_offset_hours: 0,
      clean_text: "这是一个绝对不能出现在可观测性日志里的原帖正文内容。",
      text_sha256: "b".repeat(64),
    },
  ],
};

describe("Regional Isolation, Anti-Replay HMAC Auth & ZDR Identity Stripping", () => {
  it("rejects home_region mismatch and ignores client IP headers (no IP drift)", async () => {
    const { app } = createBffRuntime({ deployRegion: "Global-Region" });
    const bodyText = JSON.stringify(samplePayload);

    // 1. Valid Global-Region token with CN-Region X-Region-Code header -> 403 HOME_REGION_MISMATCH
    const badHeaderSet = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "CN-Region",
      bodyText,
      userId: "real_uid_991",
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const res1 = await app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: badHeaderSet,
      body: bodyText,
    });
    expect(res1.status).toBe(403);
    expect(((await res1.json()) as { error_code: string }).error_code).toBe("HOME_REGION_MISMATCH");

    // 2. CN-Region issued token sent to Global-Region gateway even with Global-Region header -> 403
    const crossRegionTokenHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText,
      userId: "real_uid_991",
      homeRegion: "CN-Region",
      subscriptionTier: "PRO",
    });
    const res2 = await app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: crossRegionTokenHeaders,
      body: bodyText,
    });
    expect(res2.status).toBe(403);
    expect(((await res2.json()) as { error_code: string }).error_code).toBe("HOME_REGION_MISMATCH");

    // 3. Valid Global-Region token + roaming CN IP header must still succeed on Global-Region
    const roamingHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText,
      userId: "real_uid_991",
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const res3 = await app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: {
        ...roamingHeaders,
        "X-Forwarded-For": "223.5.5.5",
        "CF-IPCountry": "CN",
      },
      body: bodyText,
    });
    expect(res3.status).toBe(200);
  });

  it("blocks expired timestamps, replayed nonces, and tampered HMAC payloads", async () => {
    let nowEpochMs = 1_760_000_000_000;
    const { app } = createBffRuntime({
      deployRegion: "Global-Region",
      nowEpochMs: () => nowEpochMs,
    });
    const bodyText = JSON.stringify(samplePayload);

    // Expired timestamp (> 300s skew)
    const expiredHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText,
      userId: "uid_replay_1",
      homeRegion: "Global-Region",
      subscriptionTier: "PLUS",
      timestampSec: Math.floor(nowEpochMs / 1000) - 600,
    });
    const expiredRes = await app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: expiredHeaders,
      body: bodyText,
    });
    expect(expiredRes.status).toBe(401);
    expect(((await expiredRes.json()) as { error_code: string }).error_code).toBe(
      "TIMESTAMP_EXPIRED",
    );

    // Tampered payload after HMAC signing
    const validHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText,
      userId: "uid_replay_1",
      homeRegion: "Global-Region",
      subscriptionTier: "PLUS",
      timestampSec: Math.floor(nowEpochMs / 1000),
      nonce: "nonce_unique_0123456789abcdef",
    });
    const tamperedBody = JSON.stringify({ ...samplePayload, post_id: "tampered_post" });
    const tamperedRes = await app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: validHeaders,
      body: tamperedBody,
    });
    expect(tamperedRes.status).toBe(401);
    expect(((await tamperedRes.json()) as { error_code: string }).error_code).toBe(
      "INVALID_PAYLOAD_HMAC",
    );

    // Original valid request succeeds and consumes nonce
    const firstRes = await app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: validHeaders,
      body: bodyText,
    });
    expect(firstRes.status).toBe(200);

    // Replaying exact same signed request within time window fails
    nowEpochMs += 5_000;
    const replayRes = await app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers: validHeaders,
      body: bodyText,
    });
    expect(replayRes.status).toBe(401);
    expect(((await replayRes.json()) as { error_code: string }).error_code).toBe(
      "REPLAY_NONCE_DETECTED",
    );
  });

  it("strips real user_id and device_id before orchestrator/TTS and logs zero PII or post text", async () => {
    const capturedOrchestratorPayloads: unknown[] = [];
    const capturedTtsCalls: unknown[] = [];

    const runtime = createBffRuntime({
      deployRegion: "CN-Region",
      onOrchestratorCalled: (params) => capturedOrchestratorPayloads.push(params),
      onTtsCalled: (params) => capturedTtsCalls.push(params),
    });

    const bodyText = JSON.stringify({
      ...samplePayload,
      source_domain: "www.zhihu.com",
      client_cache_domain: "PRIVATE",
    });
    const realUserId = "real_user_sensitive_8848";
    const realDeviceAttest = "attest_device_hw_imei_7799";
    const headers = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "CN-Region",
      bodyText,
      userId: realUserId,
      homeRegion: "CN-Region",
      subscriptionTier: "PRO",
      deviceAttest: realDeviceAttest,
    });

    const res = await runtime.app.request("http://localhost/v2/streams/orchestrate", {
      method: "POST",
      headers,
      body: bodyText,
    });
    expect(res.status).toBe(200);
    const sseText = await res.text();

    // Check server forced PRIVATE and CN compliance flags in session_meta
    expect(sseText).toContain('"effective_cache_domain":"PRIVATE"');
    expect(sseText).toContain('"deep_synthesis_watermark":true');

    // Orchestrator and TTS payloads MUST NOT contain realUserId or realDeviceAttest
    const orchJson = JSON.stringify(capturedOrchestratorPayloads);
    const ttsJson = JSON.stringify(capturedTtsCalls);
    expect(orchJson).not.toContain(realUserId);
    expect(orchJson).not.toContain(realDeviceAttest);
    expect(ttsJson).not.toContain(realUserId);
    expect(ttsJson).not.toContain(realDeviceAttest);

    // Structured observability logs MUST NOT contain realUserId, deviceAttest, or post clean_text
    const logs = runtime.observability.getLogs();
    expect(logs.length).toBeGreaterThan(0);
    const serializedLogs = JSON.stringify(logs);
    expect(serializedLogs).not.toContain(realUserId);
    expect(serializedLogs).not.toContain(realDeviceAttest);
    expect(serializedLogs).not.toContain("绝对不能出现在可观测性日志里的原帖正文内容");
    expect(runtime.observability.getCounter("zdr_real_uid_leak_total")).toBe(0);
  });
});
