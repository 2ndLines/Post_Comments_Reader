import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_REGION_HMAC_SECRETS,
  createSignedOrchestrateHeaders,
  signTestAuthToken,
} from "../src/adapters/local";
import { computeUnitSha256 } from "../src/domain/sha256";
import { createBffRuntime } from "../src/index";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function encodeBase64UrlJson(obj: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(obj), "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function buildMockAppleJwt(claims: Record<string, unknown>): string {
  const hdr = encodeBase64UrlJson({ alg: "RS256", kid: "apple-key-1" });
  const payload = encodeBase64UrlJson(claims);
  return `${hdr}.${payload}.mock_signature_hex`;
}

describe("iOS Client Auth, Account Inspection & NDJSON Streaming Fast-Track", () => {
  it("supports 6-digit email OTP challenge lifecycle, cooldown/TTL, FREE account provisioning, and restart persistence", async () => {
    const dataDir = makeTempDir("pcr-ios-otp-");
    let fakeNowMs = 1_800_000_000_000;
    try {
      const runtime1 = createBffRuntime({
        dynamicRegionRouting: true,
        dataDir,
        nowEpochMs: () => fakeNowMs,
      });

      // Invalid email -> 400 INVALID_EMAIL
      const badEmailRes = await runtime1.app.request("http://127.0.0.1/v2/auth/email-code/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "not-an-email" }),
      });
      expect(badEmailRes.status).toBe(400);
      expect(((await badEmailRes.json()) as { error_code: string }).error_code).toBe(
        "INVALID_EMAIL",
      );

      // Valid issue -> 200 with 120s cooldown & 300s TTL
      const sendRes = await runtime1.app.request("http://127.0.0.1/v2/auth/email-code/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "Listener.One@Example.com", home_region: "CN-Region" }),
      });
      expect(sendRes.status).toBe(200);
      const sendJson = (await sendRes.json()) as {
        resend_cooldown_sec: number;
        issued_at_epoch_ms: number;
        expires_in_sec: number;
        dev_preview_code: string;
      };
      expect(sendJson.resend_cooldown_sec).toBe(120);
      expect(sendJson.issued_at_epoch_ms).toBe(fakeNowMs);
      expect(sendJson.expires_in_sec).toBe(300);
      expect(sendJson.dev_preview_code).toMatch(/^\d{6}$/);

      // Resend inside 120s cooldown -> 429 TOO_MANY_REQUESTS
      fakeNowMs += 30_000;
      const resendEarlyRes = await runtime1.app.request(
        "http://127.0.0.1/v2/auth/email-code/send",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "listener.one@example.com" }),
        },
      );
      expect(resendEarlyRes.status).toBe(429);
      expect(((await resendEarlyRes.json()) as { error_code: string }).error_code).toBe(
        "TOO_MANY_REQUESTS",
      );

      // Wrong 6-digit code -> 401 INVALID_EMAIL_CODE
      const wrongCode = sendJson.dev_preview_code === "000000" ? "111111" : "000000";
      const wrongRes = await runtime1.app.request("http://127.0.0.1/v2/auth/email-code/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "listener.one@example.com", code: wrongCode }),
      });
      expect(wrongRes.status).toBe(401);
      expect(((await wrongRes.json()) as { error_code: string }).error_code).toBe(
        "INVALID_EMAIL_CODE",
      );

      // Advance past 300s TTL -> 410 EMAIL_CODE_EXPIRED
      fakeNowMs += 275_000;
      const expiredRes = await runtime1.app.request("http://127.0.0.1/v2/auth/email-code/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "listener.one@example.com",
          code: sendJson.dev_preview_code,
        }),
      });
      expect(expiredRes.status).toBe(410);
      expect(((await expiredRes.json()) as { error_code: string }).error_code).toBe(
        "EMAIL_CODE_EXPIRED",
      );

      // Issue fresh challenge and verify -> provisions FREE user in CN-Region
      fakeNowMs += 10_000;
      const sendRes2 = await runtime1.app.request("http://127.0.0.1/v2/auth/email-code/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "listener.one@example.com", home_region: "CN-Region" }),
      });
      expect(sendRes2.status).toBe(200);
      const sendJson2 = (await sendRes2.json()) as { dev_preview_code: string };

      const verifyRes = await runtime1.app.request("http://127.0.0.1/v2/auth/email-code/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "listener.one@example.com",
          code: sendJson2.dev_preview_code,
          home_region: "CN-Region",
        }),
      });
      expect(verifyRes.status).toBe(200);
      const verifyJson = (await verifyRes.json()) as {
        is_new_account: boolean;
        account: {
          account_id: string;
          email: string;
          home_region: string;
          tier: string;
          monthly_quota_ms: number;
          remaining_quota_ms: number;
        };
        session: { access_token: string; home_region: string; hmac_signing_key: string };
      };
      expect(verifyJson.is_new_account).toBe(true);
      expect(verifyJson.account.email).toBe("listener.one@example.com");
      expect(verifyJson.account.home_region).toBe("CN-Region");
      expect(verifyJson.account.tier).toBe("FREE");
      expect(verifyJson.account.remaining_quota_ms).toBe(verifyJson.account.monthly_quota_ms);
      expect(verifyJson.session.access_token.length).toBeGreaterThan(20);

      // Replay of consumed OTP code -> rejected (410 EMAIL_CODE_EXPIRED)
      const replayRes = await runtime1.app.request("http://127.0.0.1/v2/auth/email-code/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "listener.one@example.com",
          code: sendJson2.dev_preview_code,
        }),
      });
      expect(replayRes.status).toBe(410);

      // Verify OTP codes are never persisted to users.json
      const rawUsersDisk = fs.readFileSync(path.join(dataDir, "users.json"), "utf8");
      expect(rawUsersDisk).not.toContain(sendJson2.dev_preview_code);

      // Restart BFF runtime and log in again -> returns same account_id with is_new_account = false
      fakeNowMs += 130_000;
      const runtime2 = createBffRuntime({
        dynamicRegionRouting: true,
        dataDir,
        nowEpochMs: () => fakeNowMs,
      });
      const sendRes3 = await runtime2.app.request("http://127.0.0.1/v2/auth/email-code/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "listener.one@example.com" }),
      });
      expect(sendRes3.status).toBe(200);
      const code3 = ((await sendRes3.json()) as { dev_preview_code: string }).dev_preview_code;

      const loginAgainRes = await runtime2.app.request(
        "http://127.0.0.1/v2/auth/email-code/verify",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email: "listener.one@example.com", code: code3 }),
        },
      );
      expect(loginAgainRes.status).toBe(200);
      const loginAgainJson = (await loginAgainRes.json()) as {
        is_new_account: boolean;
        account: { account_id: string };
      };
      expect(loginAgainJson.is_new_account).toBe(false);
      expect(loginAgainJson.account.account_id).toBe(verifyJson.account.account_id);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("supports Sign in with Apple (raw JWT & base64-encoded Data) and enforces GET /v2/account/me + erasure checks", async () => {
    const dataDir = makeTempDir("pcr-ios-apple-me-");
    const fakeNowMs = 1_800_000_000_000;
    try {
      const runtime1 = createBffRuntime({
        dynamicRegionRouting: true,
        dataDir,
        nowEpochMs: () => fakeNowMs,
      });

      // Invalid / expired Apple identity token -> 401 AUTH_REJECTED
      const badAppleRes = await runtime1.app.request("http://127.0.0.1/v2/auth/apple", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identity_token: "not-a-valid-jwt",
          authorization_code: "auth_code_bad",
        }),
      });
      expect(badAppleRes.status).toBe(401);
      expect(((await badAppleRes.json()) as { error_code: string }).error_code).toBe(
        "AUTH_REJECTED",
      );

      const expiredJwt = buildMockAppleJwt({
        sub: "apple_user_exp",
        exp: Math.floor(fakeNowMs / 1000) - 60,
      });
      const expiredAppleRes = await runtime1.app.request("http://127.0.0.1/v2/auth/apple", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identity_token: expiredJwt,
          authorization_code: "auth_code_exp",
        }),
      });
      expect(expiredAppleRes.status).toBe(401);

      // Valid Apple JWT -> provisions account bound to apple_sub_hash
      const validJwt = buildMockAppleJwt({
        sub: "apple_unique_sub_001",
        email: "apple_listener@privaterelay.appleid.com",
        exp: Math.floor(fakeNowMs / 1000) + 3600,
      });
      const appleCreateRes = await runtime1.app.request("http://127.0.0.1/v2/auth/apple", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identity_token: validJwt,
          authorization_code: "auth_code_001",
          display_name: "Apple Listener",
          home_region: "Global-Region",
        }),
      });
      expect(appleCreateRes.status).toBe(200);
      const appleCreateJson = (await appleCreateRes.json()) as {
        is_new_account: boolean;
        account: {
          account_id: string;
          display_name: string;
          home_region: string;
          tier: string;
          remaining_quota_ms: number;
          monthly_quota_ms: number;
        };
        session: { access_token: string; hmac_signing_key: string };
      };
      expect(appleCreateJson.is_new_account).toBe(true);
      expect(appleCreateJson.account.display_name).toBe("Apple Listener");
      expect(appleCreateJson.account.home_region).toBe("Global-Region");
      expect(appleCreateJson.account.tier).toBe("FREE");

      // Second Apple login with Base64-encoded Data(utf8) after restart -> same account_id
      const runtime2 = createBffRuntime({
        dynamicRegionRouting: true,
        dataDir,
        nowEpochMs: () => fakeNowMs,
      });
      const base64Jwt = Buffer.from(validJwt, "utf8").toString("base64");
      const appleRepeatRes = await runtime2.app.request("http://127.0.0.1/v2/auth/apple", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identity_token: base64Jwt,
          authorization_code: "auth_code_002",
        }),
      });
      expect(appleRepeatRes.status).toBe(200);
      const appleRepeatJson = (await appleRepeatRes.json()) as {
        is_new_account: boolean;
        account: { account_id: string };
        session: { access_token: string; hmac_signing_key: string };
      };
      expect(appleRepeatJson.is_new_account).toBe(false);
      expect(appleRepeatJson.account.account_id).toBe(appleCreateJson.account.account_id);

      // GET /v2/account/me without Bearer -> 401
      const unauthMe = await runtime2.app.request("http://127.0.0.1/v2/account/me");
      expect(unauthMe.status).toBe(401);

      // GET /v2/account/me with mismatched region header -> 403 REGION_TOKEN_MISMATCH
      const token = await signTestAuthToken({
        userId: appleCreateJson.account.account_id,
        homeRegion: "Global-Region",
        subscriptionTier: "FREE",
        expSec: Math.floor(fakeNowMs / 1000) + 3600,
      });
      const mismatchMe = await runtime2.app.request("http://127.0.0.1/v2/account/me", {
        headers: {
          Authorization: `Bearer ${token}`,
          "X-Region-Code": "CN-Region",
        },
      });
      expect(mismatchMe.status).toBe(403);
      expect(((await mismatchMe.json()) as { error_code: string }).error_code).toBe(
        "REGION_TOKEN_MISMATCH",
      );

      // Valid GET /v2/account/me -> 200, zero quota deducted
      const okMe = await runtime2.app.request("http://127.0.0.1/v2/account/me", {
        headers: {
          Authorization: `Bearer ${token}`,
          "X-Region-Code": "Global-Region",
        },
      });
      expect(okMe.status).toBe(200);
      const okMeJson = (await okMe.json()) as {
        account: {
          account_id: string;
          display_name: string;
          tier: string;
          remaining_quota_ms: number;
          monthly_quota_ms: number;
          daily_calls_used: number;
          erased: boolean;
        };
        ios_prefs: Record<string, unknown>;
      };
      expect(okMeJson.account.account_id).toBe(appleCreateJson.account.account_id);
      expect(okMeJson.account.remaining_quota_ms).toBe(appleCreateJson.account.monthly_quota_ms);
      expect(okMeJson.account.daily_calls_used).toBe(0);
      expect(okMeJson.account.erased).toBe(false);
      expect(okMeJson.ios_prefs).toBeDefined();

      // Erase account -> GET /v2/account/me returns 401 ACCOUNT_ERASED
      const eraseHeaders = await createSignedOrchestrateHeaders({
        method: "DELETE",
        path: "/v2/account/erasure",
        regionCode: "Global-Region",
        bodyText: "",
        userId: appleCreateJson.account.account_id,
        homeRegion: "Global-Region",
        subscriptionTier: "FREE",
        timestampSec: Math.floor(fakeNowMs / 1000),
        hmacSecret: DEFAULT_REGION_HMAC_SECRETS["Global-Region"],
      });
      const eraseRes = await runtime2.app.request("http://127.0.0.1/v2/account/erasure", {
        method: "DELETE",
        headers: { ...eraseHeaders, Authorization: `Bearer ${token}` },
      });
      expect(eraseRes.status).toBe(200);

      const erasedMe = await runtime2.app.request("http://127.0.0.1/v2/account/me", {
        headers: {
          Authorization: `Bearer ${token}`,
          "X-Region-Code": "Global-Region",
        },
      });
      expect(erasedMe.status).toBe(401);
      expect(((await erasedMe.json()) as { error_code: string }).error_code).toBe("ACCOUNT_ERASED");
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("streams NDJSON main-post fast-track immediately before delayed comment track completes and aborts on post_aborted", async () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();
    let releaseComments: () => void = () => {};
    const commentsGate = new Promise<void>((resolve) => {
      releaseComments = resolve;
    });
    let abortNextRequest = false;

    const mainSha = computeUnitSha256("u_post", "op_user", "主帖正文第一时间极速播报。");
    const cmt1Sha = computeUnitSha256("u_cmt_1", "alice", "第一条高赞评论延后到达。");
    const cmt2Sha = computeUnitSha256("u_cmt_2", "bob", "第二条不同作者评论接续。");

    const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const urlStr = String(input);
      if (!urlStr.endsWith("/internal/v2/streams/plan")) {
        return new Response("Not Found", { status: 404 });
      }
      const reqJson = JSON.parse(String(init?.body ?? "{}")) as { ephemeral_task_id: string };
      const taskId = reqJson.ephemeral_task_id;

      if (abortNextRequest) {
        const abortNdjson = [
          JSON.stringify({
            event: "session_meta",
            ephemeral_task_id: taskId,
            region_code: "CN-Region",
            detected_source_lang: "zh-CN",
            effective_target_lang: "zh-CN",
            need_translation: false,
            override_rejected_reason: null,
            suppress_emotions_to_neutral: false,
          }),
          JSON.stringify({
            event: "post_aborted",
            ephemeral_task_id: taskId,
            reason: "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED",
            aborted_unit_id: "u_post",
          }),
        ].join("\n");
        return new Response(`${abortNdjson}\n`, {
          status: 200,
          headers: { "Content-Type": "application/x-ndjson; charset=utf-8" },
        });
      }

      const ndjsonStream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const pushLine = (obj: Record<string, unknown>) => {
            controller.enqueue(encoder.encode(`${JSON.stringify(obj)}\n`));
          };
          pushLine({
            event: "session_meta",
            ephemeral_task_id: taskId,
            region_code: "Global-Region",
            detected_source_lang: "zh-CN",
            effective_target_lang: "zh-CN",
            need_translation: false,
            override_rejected_reason: null,
            suppress_emotions_to_neutral: false,
          });
          pushLine({
            event: "verified_draft",
            ephemeral_task_id: taskId,
            utterance_seq: 1,
            chapter_id: "ch_01",
            chapter_title: "主帖正文",
            utterance_kind: "SAME_LANG_VERBATIM",
            unit_id: "u_post",
            author_id: "op_user",
            is_anonymous: false,
            is_op: true,
            parent_author_entity_id: null,
            emotion: "NEUTRAL",
            pause_before_ms: 550,
            text_sha256: mainSha,
            synthesized_text: "主帖正文第一时间极速播报。",
          });

          // Wait deterministically until test asserts Phase 1 fast-track SSE frames already arrived
          await commentsGate;

          pushLine({
            event: "verified_draft",
            ephemeral_task_id: taskId,
            utterance_seq: 2,
            chapter_id: "ch_02",
            chapter_title: "精选评论",
            utterance_kind: "SAME_LANG_VERBATIM",
            unit_id: "u_cmt_1",
            author_id: "alice",
            is_anonymous: false,
            is_op: false,
            parent_author_entity_id: "op_op_user",
            emotion: "NEUTRAL",
            pause_before_ms: 200,
            text_sha256: cmt1Sha,
            synthesized_text: "第一条高赞评论延后到达。",
          });
          pushLine({
            event: "verified_draft",
            ephemeral_task_id: taskId,
            utterance_seq: 3,
            chapter_id: "ch_02",
            chapter_title: "精选评论",
            utterance_kind: "SAME_LANG_VERBATIM",
            unit_id: "u_cmt_2",
            author_id: "bob",
            is_anonymous: false,
            is_op: false,
            parent_author_entity_id: "auth_alice",
            emotion: "NEUTRAL",
            pause_before_ms: 200,
            text_sha256: cmt2Sha,
            synthesized_text: "第二条不同作者评论接续。",
          });
          pushLine({
            event: "plan_completed",
            ephemeral_task_id: taskId,
            emitted_count: 3,
            guard_metrics: {},
          });
          controller.close();
        },
      });

      return new Response(ndjsonStream, {
        status: 200,
        headers: { "Content-Type": "application/x-ndjson; charset=utf-8" },
      });
    }) as typeof fetch;

    const runtime = createBffRuntime({
      deployRegion: "Global-Region",
      orchestratorUrl: "http://127.0.0.1:8788",
      fetchImpl: mockFetch,
    });
    const uid = "usr_fasttrack_01";
    await runtime.ports.quotaLedger.setRemainingQuotaMsForTest(uid, 60_000, "PRO");

    const reqBody = JSON.stringify({
      post_id: "post_fast_track_01",
      source_domain: "www.reddit.com",
      client_cache_domain: "PRIVATE",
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
        has_video: false,
        video_chapter_mode: "NONE",
        detected_audio_lang: null,
      },
      units: [
        {
          unit_id: "u_post",
          unit_kind: "POST_BODY",
          author_id: "op_user",
          is_anonymous: false,
          parent_id: null,
          lineage_degraded: false,
          media_only_type: "NONE",
          upvotes: 100,
          published_offset_hours: 0,
          clean_text: "主帖正文第一时间极速播报。",
          text_sha256: mainSha,
        },
        {
          unit_id: "u_cmt_1",
          unit_kind: "COMMENT",
          author_id: "alice",
          is_anonymous: false,
          parent_id: "u_post",
          lineage_degraded: false,
          media_only_type: "NONE",
          upvotes: 50,
          published_offset_hours: 1,
          clean_text: "第一条高赞评论延后到达。",
          text_sha256: cmt1Sha,
        },
        {
          unit_id: "u_cmt_2",
          unit_kind: "COMMENT",
          author_id: "bob",
          is_anonymous: false,
          parent_id: "u_cmt_1",
          lineage_degraded: false,
          media_only_type: "NONE",
          upvotes: 30,
          published_offset_hours: 2,
          clean_text: "第二条不同作者评论接续。",
          text_sha256: cmt2Sha,
        },
      ],
    });
    const headers = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: reqBody,
      userId: uid,
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });

    const res = await runtime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
      method: "POST",
      headers,
      body: reqBody,
    });
    expect(res.status).toBe(200);
    const reader = res.body?.getReader();
    expect(reader).toBeDefined();

    // Read until main-post utterance_ready arrives WHILE commentsGate is STILL locked!
    let sseAccumulated = "";
    while (reader && !sseAccumulated.includes('"unit_id":"u_post"')) {
      const next = await reader.read();
      if (next.done) {
        break;
      }
      sseAccumulated += decoder.decode(next.value, { stream: true });
    }
    expect(sseAccumulated).toContain("event: session_meta");
    expect(sseAccumulated).toContain('"unit_id":"u_post"');
    expect(sseAccumulated).toContain('"voice_slot":"OP_DEDICATED"');
    expect(sseAccumulated).not.toContain('"unit_id":"u_cmt_1"');

    // Now unblock delayed comment chunks and read the rest of the stream
    releaseComments();
    while (reader) {
      const next = await reader.read();
      if (next.done) {
        break;
      }
      sseAccumulated += decoder.decode(next.value, { stream: true });
    }
    expect(sseAccumulated).toContain('"unit_id":"u_cmt_1"');
    expect(sseAccumulated).toContain('"unit_id":"u_cmt_2"');
    expect(runtime.observability.getCounter("adjacent_speaker_voice_collision_total")).toBe(0);

    // Abort signal over NDJSON must return HTTP 403 before opening SSE stream
    abortNextRequest = true;
    const cnRuntime = createBffRuntime({
      deployRegion: "CN-Region",
      orchestratorUrl: "http://127.0.0.1:8788",
      fetchImpl: mockFetch,
    });
    const cnHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "CN-Region",
      bodyText: reqBody,
      userId: "usr_fasttrack_cn",
      homeRegion: "CN-Region",
      subscriptionTier: "PRO",
    });
    const abortedRes = await cnRuntime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
      method: "POST",
      headers: cnHeaders,
      body: reqBody,
    });
    expect(abortedRes.status).toBe(403);
    expect(((await abortedRes.json()) as { error_code: string }).error_code).toBe(
      "MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED",
    );
  });
});
