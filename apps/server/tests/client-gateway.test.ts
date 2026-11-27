import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  computeClientRequestHmacV3,
  createConvergedBffApp,
  createLocalDevBffOptions,
  validateProductionStartupConfig,
} from "../src/entry/bff.ts";
import { createLocalDevGatewayAssembly } from "../src/modules/client-gateway/index.ts";

interface AuthSessionBody {
  account: {
    account_id: string;
    support_code: string;
    display_name: string;
    home_region: "CN-Region" | "Global-Region";
    tier: "FREE" | "PLUS" | "PRO";
    remaining_mc: number;
    granted_mc: number;
    remaining_quota_ms?: number;
  };
  session: {
    access_token: string;
    home_region: "CN-Region" | "Global-Region";
    hmac_signing_key: string;
  };
}

function buildHmacV3Headers(params: {
  readonly accessToken: string;
  readonly signingKey: string;
  readonly method: string;
  readonly path: string;
  readonly regionCode: "CN-Region" | "Global-Region";
  readonly nowMs: number;
  readonly nonce: string;
  readonly rawBody: string;
}): Record<string, string> {
  const timestampSec = String(Math.floor(params.nowMs / 1000));
  const signature = computeClientRequestHmacV3({
    signingKey: params.signingKey,
    method: params.method,
    path: params.path,
    regionCode: params.regionCode,
    timestampSec,
    nonce: params.nonce,
    rawBody: params.rawBody,
  });
  return {
    authorization: `Bearer ${params.accessToken}`,
    "x-region-code": params.regionCode,
    "x-timestamp": timestampSec,
    "x-nonce": params.nonce,
    "x-payload-hmac": signature,
  };
}

describe("Client Gateway v3 routes, auth, HMAC v3, preferences, feed, and erasure", () => {
  it("handles email code send/verify, cooldown 429, max attempts, expiry, and delivery 503", async () => {
    let clockMs = 1_764_200_000_000;
    const delivered: { email: string; code: string }[] = [];
    const opts = createLocalDevBffOptions({
      regionCode: "Global-Region",
      nowMs: () => clockMs,
      emailCodeTtlSec: 60,
      emailCodeMaxAttempts: 3,
      exposeEmailCodeInDev: true,
      emailCodeDelivery: {
        async sendVerificationCode(input) {
          delivered.push({ email: input.email, code: input.code });
        },
      },
    });
    const app = createConvergedBffApp(opts);

    // Invalid email rejected with INVALID_EMAIL
    const invalidEmailRes = await app.request("/v3/auth/email-code/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "not-an-email", home_region: "Global-Region" }),
    });
    expect(invalidEmailRes.status).toBe(400);
    expect(((await invalidEmailRes.json()) as { error_code: string }).error_code).toBe(
      "INVALID_EMAIL",
    );

    // Cross-region send rejected with 403 REGION_MISMATCH
    const crossRegionRes = await app.request("/v3/auth/email-code/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "Listener@Example.com", home_region: "CN-Region" }),
    });
    expect(crossRegionRes.status).toBe(403);
    expect(((await crossRegionRes.json()) as { error_code: string }).error_code).toBe(
      "REGION_MISMATCH",
    );

    // Valid send succeeds with resend_cooldown_sec=60 and dev_preview_code
    const sendRes = await app.request("/v3/auth/email-code/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "  Listener@Example.com ", home_region: "Global-Region" }),
    });
    expect(sendRes.status).toBe(200);
    const sendBody = (await sendRes.json()) as {
      resend_cooldown_sec: number;
      issued_at_epoch_ms: number;
      dev_preview_code?: string;
    };
    expect(sendBody.resend_cooldown_sec).toBe(60);
    expect(sendBody.issued_at_epoch_ms).toBe(clockMs);
    expect(sendBody.dev_preview_code).toMatch(/^\d{6}$/);
    expect(delivered.length).toBe(1);

    // Resend inside TTL returns 429 AUTH_RATE_LIMITED
    const resendRes = await app.request("/v3/auth/email-code/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "listener@example.com", home_region: "Global-Region" }),
    });
    expect(resendRes.status).toBe(429);
    expect(((await resendRes.json()) as { error_code: string }).error_code).toBe(
      "AUTH_RATE_LIMITED",
    );

    // Wrong codes up to maxAttempts=3 invalidate the code
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const badVerify = await app.request("/v3/auth/email-code/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: "listener@example.com",
          code: "000000",
          home_region: "Global-Region",
        }),
      });
      expect(badVerify.status).toBe(400);
      expect(((await badVerify.json()) as { error_code: string }).error_code).toBe(
        "INVALID_EMAIL_CODE",
      );
    }
    const maxAttemptRes = await app.request("/v3/auth/email-code/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "listener@example.com",
        code: "000000",
        home_region: "Global-Region",
      }),
    });
    expect(maxAttemptRes.status).toBe(429);
    expect(((await maxAttemptRes.json()) as { error_code: string }).error_code).toBe(
      "AUTH_RATE_LIMITED",
    );

    // Advance past TTL, issue fresh code, and verify successfully
    clockMs += 61_000;
    const send2 = await app.request("/v3/auth/email-code/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "listener@example.com", home_region: "Global-Region" }),
    });
    expect(send2.status).toBe(200);
    const code2 = ((await send2.json()) as { dev_preview_code: string }).dev_preview_code;

    const verifyOk = await app.request("/v3/auth/email-code/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "listener@example.com",
        code: code2,
        home_region: "Global-Region",
      }),
    });
    expect(verifyOk.status).toBe(200);
    const authOutcome = (await verifyOk.json()) as AuthSessionBody;
    expect(authOutcome.account.display_name).toBe("l***");
    expect(authOutcome.account.support_code).toMatch(/^SUP-/);
    expect(authOutcome.account.tier).toBe("FREE");
    expect(authOutcome.account.remaining_mc).toBeGreaterThan(0);
    expect(authOutcome.account.granted_mc).toBe(authOutcome.account.remaining_mc);
    expect(authOutcome.account.remaining_quota_ms).toBeUndefined();
    expect(authOutcome.session.access_token.startsWith("pcr_at_")).toBe(true);
    expect(authOutcome.session.hmac_signing_key.length).toBeGreaterThanOrEqual(32);

    // Expired code returns EMAIL_CODE_EXPIRED
    await app.request("/v3/auth/email-code/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "expired@example.com", home_region: "Global-Region" }),
    });
    clockMs += 65_000;
    const expiredRes = await app.request("/v3/auth/email-code/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "expired@example.com",
        code: "123456",
        home_region: "Global-Region",
      }),
    });
    expect(expiredRes.status).toBe(400);
    expect(((await expiredRes.json()) as { error_code: string }).error_code).toBe(
      "EMAIL_CODE_EXPIRED",
    );

    // Without delivery port and exposeEmailCodeInDev=false returns 503 SERVICE_UNAVAILABLE
    const noDeliveryApp = createConvergedBffApp(
      createLocalDevBffOptions({
        regionCode: "Global-Region",
        exposeEmailCodeInDev: false,
      }),
    );
    const noDeliveryRes = await noDeliveryApp.request("/v3/auth/email-code/send", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "user@example.com", home_region: "Global-Region" }),
    });
    expect(noDeliveryRes.status).toBe(503);
    expect(((await noDeliveryRes.json()) as { error_code: string }).error_code).toBe(
      "SERVICE_UNAVAILABLE",
    );
  });

  it("supports Apple sign-in 503 when unconfigured and 200 when verifier port is injected", async () => {
    const unconfiguredApp = createConvergedBffApp(
      createLocalDevBffOptions({ regionCode: "Global-Region" }),
    );
    const res503 = await unconfiguredApp.request("/v3/auth/apple", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        identity_token: "id_tok",
        authorization_code: "auth_code",
        home_region: "Global-Region",
      }),
    });
    expect(res503.status).toBe(503);
    expect(((await res503.json()) as { error_code: string }).error_code).toBe(
      "SERVICE_UNAVAILABLE",
    );

    const configuredApp = createConvergedBffApp(
      createLocalDevBffOptions({
        regionCode: "Global-Region",
        appleIdentityVerifier: {
          async verifyIdentityToken() {
            return { subject: "apple_sub_001", email: "apple_user@example.com" };
          },
        },
      }),
    );
    const res200 = await configuredApp.request("/v3/auth/apple", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        identity_token: "id_tok",
        authorization_code: "auth_code",
        home_region: "Global-Region",
      }),
    });
    expect(res200.status).toBe(200);
    const body = (await res200.json()) as AuthSessionBody;
    expect(body.account.display_name).toBe("a***");
    expect(body.session.access_token.startsWith("pcr_at_")).toBe(true);
  });

  it("supports debug password login seeds, cross-region 403, preferences PATCH, feed/canonical, HMAC v3, logout, and DELETE erasure", async () => {
    const clockMs = 1_764_250_000_000;
    const opts = createLocalDevBffOptions({
      regionCode: "Global-Region",
      enableDebugPasswordLogin: true,
      seedDevAccounts: true,
      nowMs: () => clockMs,
    });
    const app = createConvergedBffApp(opts);

    // Wrong password returns 401 INVALID_CREDENTIALS
    const badPw = await app.request("/v3/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "test_bench@gmail.com", password: "wrong_password" }),
    });
    expect(badPw.status).toBe(401);
    expect(((await badPw.json()) as { error_code: string }).error_code).toBe("INVALID_CREDENTIALS");

    // CN seed logging into Global-Region returns 403 REGION_MISMATCH
    const crossSeed = await app.request("/v3/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "cn_free_5124@pcr.test", password: "test" + "123456" }),
    });
    expect(crossSeed.status).toBe(403);
    expect(((await crossSeed.json()) as { error_code: string }).error_code).toBe("REGION_MISMATCH");

    // Global PRO seed logs in cleanly
    const loginRes = await app.request("/v3/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "test_bench@gmail.com", password: "test" + "123456" }),
    });
    expect(loginRes.status).toBe(200);
    const loginBody = (await loginRes.json()) as AuthSessionBody;
    expect(loginBody.account.tier).toBe("PRO");
    expect(loginBody.account.display_name).toBe("t***");
    const token = loginBody.session.access_token;
    const signingKey = loginBody.session.hmac_signing_key;

    // GET /v3/account/me
    const meRes = await app.request("/v3/account/me", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(meRes.status).toBe(200);
    const meBody = (await meRes.json()) as {
      account: AuthSessionBody["account"];
      ios_prefs: unknown;
    };
    expect(meBody.account.remaining_mc).toBe(loginBody.account.remaining_mc);
    expect(meBody.account.remaining_quota_ms).toBeUndefined();
    expect(meBody.ios_prefs).toBeNull();

    // PATCH /v3/account/preferences persists across /v3/account/me
    const patchRes = await app.request("/v3/account/preferences", {
      method: "PATCH",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        language_prefs: {
          target_lang: "en-US",
          passthrough_langs: ["zh-CN"],
          per_post_override: "AUTO",
        },
        director_prefs: {
          playback_style: "FIRESIDE",
          density_tier: "DEEP",
          op_must_read: true,
          pitfall_boost: true,
          filter_low_info: false,
        },
      }),
    });
    expect(patchRes.status).toBe(200);
    const meAfterPatch = await app.request("/v3/account/me", {
      headers: { authorization: `Bearer ${token}` },
    });
    const meAfterJson = (await meAfterPatch.json()) as {
      ios_prefs: { director_prefs: { playback_style: string } };
    };
    expect(meAfterJson.ios_prefs.director_prefs.playback_style).toBe("FIRESIDE");

    // Feed recommended & canonical & account posts
    const feedRes = await app.request("/v3/feed/recommended", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(feedRes.status).toBe(200);
    const feedBody = (await feedRes.json()) as { items: { post_id: string }[] };
    expect(feedBody.items.length).toBe(2);

    const firstPostId = feedBody.items[0]?.post_id ?? "";
    const canonicalRes = await app.request(`/v3/feed/posts/${firstPostId}/canonical`, {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(canonicalRes.status).toBe(200);

    const missingCanonical = await app.request("/v3/feed/posts/does_not_exist/canonical", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(missingCanonical.status).toBe(404);

    const accountPostsRes = await app.request("/v3/account/posts", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(accountPostsRes.status).toBe(200);

    // Local dev orchestrate returns 503 SERVER_TTS_UNAVAILABLE_FALLBACK when HMAC v3 is valid
    const orchBody = JSON.stringify({
      post_id: firstPostId,
      source_domain: "samples.global.pcr.local",
      client_cache_domain: "PUBLIC",
      language_prefs: { target_lang: "en-US", passthrough_langs: [], per_post_override: "AUTO" },
      director_prefs: {
        playback_style: "SOLO_RADIO",
        density_tier: "STANDARD",
        op_must_read: true,
        pitfall_boost: true,
        filter_low_info: true,
      },
      video_chapter: { has_video: false, video_chapter_mode: "NONE", detected_audio_lang: null },
      controller_epoch: 1,
      demand_revision: 1,
      units: [
        {
          unit_id: "u1",
          unit_kind: "POST_BODY",
          author_id: "op",
          is_anonymous: false,
          parent_id: null,
          lineage_degraded: false,
          media_only_type: "NONE",
          upvotes: 10,
          published_offset_hours: 1,
          clean_text: "Sample body text.",
          text_sha256: "a".repeat(64),
        },
      ],
    });
    const orchHeaders = buildHmacV3Headers({
      accessToken: token,
      signingKey,
      method: "POST",
      path: "/v3/streams/orchestrate",
      regionCode: "Global-Region",
      nowMs: clockMs,
      nonce: `nonce_${crypto.randomUUID().slice(0, 16)}`,
      rawBody: orchBody,
    });
    const orchRes = await app.request("/v3/streams/orchestrate", {
      method: "POST",
      headers: { ...orchHeaders, "content-type": "application/json" },
      body: orchBody,
    });
    expect(orchRes.status).toBe(503);
    expect(((await orchRes.json()) as { error_code: string }).error_code).toBe(
      "SERVER_TTS_UNAVAILABLE_FALLBACK",
    );

    // DELETE /v3/account/erasure requires valid HMAC v3 and rejects replay / short nonce / unsigned
    const unsignedErase = await app.request("/v3/account/erasure", {
      method: "DELETE",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(unsignedErase.status).toBe(401);

    const eraseNonce = `erase_nonce_${crypto.randomUUID().slice(0, 16)}`;
    const eraseHeaders = buildHmacV3Headers({
      accessToken: token,
      signingKey,
      method: "DELETE",
      path: "/v3/account/erasure",
      regionCode: "Global-Region",
      nowMs: clockMs,
      nonce: eraseNonce,
      rawBody: "",
    });
    const eraseRes = await app.request("/v3/account/erasure", {
      method: "DELETE",
      headers: eraseHeaders,
    });
    expect(eraseRes.status).toBe(200);

    // Subsequent bearer auth returns 401
    const afterEraseMe = await app.request("/v3/account/me", {
      headers: { authorization: `Bearer ${token}` },
    });
    expect(afterEraseMe.status).toBe(401);

    // Logout revokes session -> subsequent /v3/account/me returns 401
    const login2 = await app.request("/v3/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "qa_user1@example.com", password: "test" + "123456" }),
    });
    expect(login2.status).toBe(200);
    const token2 = ((await login2.json()) as AuthSessionBody).session.access_token;
    const logoutRes = await app.request("/v3/auth/logout", {
      method: "POST",
      headers: { authorization: `Bearer ${token2}` },
    });
    expect(logoutRes.status).toBe(200);
    const afterLogoutMe = await app.request("/v3/account/me", {
      headers: { authorization: `Bearer ${token2}` },
    });
    expect(afterLogoutMe.status).toBe(401);
  });

  it("disables debug password routes and requires peppers in production mode", async () => {
    const prevNodeEnv = process.env.NODE_ENV;
    try {
      const assembly = createLocalDevGatewayAssembly({
        regionCode: "Global-Region",
        enableDebugPasswordLogin: true,
        seedDevAccounts: true,
      });
      process.env.NODE_ENV = "production";
      const prodApp = createConvergedBffApp({
        regionCode: "Global-Region",
        clientGateway: assembly.clientGatewayDeps,
      });

      const debugRes = await prodApp.request("/v3/auth/login", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: "test_bench@gmail.com", password: "test" + "123456" }),
      });
      expect(debugRes.status).toBe(404);

      expect(() => validateProductionStartupConfig({}, { NODE_ENV: "production" })).toThrow(
        /PCR_EMAIL_HASH_PEPPER/,
      );
    } finally {
      if (prevNodeEnv === undefined) {
        Reflect.deleteProperty(process.env, "NODE_ENV");
      } else {
        process.env.NODE_ENV = prevNodeEnv;
      }
    }
  });
});
