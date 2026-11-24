import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MockTtsProvider, createSignedOrchestrateHeaders } from "../src/adapters/local";
import { computeUnitSha256, sha256HexSync } from "../src/domain/sha256";
import { createBffRuntime } from "../src/index";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function toBase64Url(input: Buffer | string): string {
  return Buffer.from(input)
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function createRs256Signer() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const pubJwk = publicKey.export({ format: "jwk" }) as Record<string, unknown>;
  const jwkWithKid = { ...pubJwk, kid: "test-rsa-kid-1", alg: "RS256", use: "sig" };

  const signJwt = (claims: Record<string, unknown>): string => {
    const hdrB64 = toBase64Url(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "test-rsa-kid-1" }));
    const payloadB64 = toBase64Url(JSON.stringify(claims));
    const signingInput = `${hdrB64}.${payloadB64}`;
    const sig = crypto.sign("RSA-SHA256", Buffer.from(signingInput, "utf8"), privateKey);
    return `${signingInput}.${toBase64Url(sig)}`;
  };

  return { jwkWithKid, signJwt };
}

function handleMockXRequest(urlStr: string, init?: RequestInit): Response | null {
  if (urlStr === "https://mock-x.example.test/2/oauth2/token") {
    const form = new URLSearchParams(String(init?.body ?? ""));
    const valid =
      form.get("grant_type") === "authorization_code" &&
      form.get("code") === "x_valid_code" &&
      Boolean(form.get("code_verifier"));
    return valid
      ? new Response(
          JSON.stringify({ access_token: "x_ephemeral_secret_tok_98765", token_type: "bearer" }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )
      : new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
  }
  if (urlStr === "https://mock-x.example.test/2/users/me") {
    const authHdr = new Headers(init?.headers).get("Authorization");
    if (authHdr !== "Bearer x_ephemeral_secret_tok_98765") {
      return new Response("Unauthorized", { status: 401 });
    }
    return new Response(
      JSON.stringify({
        data: { id: "x_user_99001", name: "Global X Listener", username: "xlistener" },
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  }
  return null;
}

function buildMockOAuthFetch(jwkWithKid: Record<string, unknown>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const urlStr = String(input);
    if (
      urlStr === "https://mock-apple.example.test/keys" ||
      urlStr === "https://mock-google.example.test/certs"
    ) {
      return new Response(JSON.stringify({ keys: [jwkWithKid] }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (urlStr.startsWith("http://127.0.0.1:9/")) {
      throw new TypeError("fetch failed: ECONNREFUSED");
    }
    return handleMockXRequest(urlStr, init) ?? new Response("Not Found", { status: 404 });
  }) as typeof fetch;
}

describe("Global Edition OAuth (Apple/Google RS256 JWKS, X PKCE) & Regional Auth Bootstrap", () => {
  it("verifies Apple RS256 JWKS signatures, issuers, audiences, and nonces", async () => {
    const dataDir = makeTempDir("pcr-global-apple-jwks-");
    const fakeNowMs = 1_800_000_000_000;
    const { jwkWithKid, signJwt } = createRs256Signer();
    const mockFetch = buildMockOAuthFetch(jwkWithKid);

    try {
      const runtime = createBffRuntime({
        deployRegion: "Global-Region",
        dataDir,
        nowEpochMs: () => fakeNowMs,
        fetchImpl: mockFetch,
        oidcAuthConfig: {
          enforceOidcSignature: true,
          appleJwksUrl: "https://mock-apple.example.test/keys",
          appleAudiences: ["com.example.pcr.global"],
        },
      });

      const expSec = Math.floor(fakeNowMs / 1000) + 600;
      const validAppleJwt = signJwt({
        iss: "https://appleid.apple.com",
        aud: "com.example.pcr.global",
        sub: "apple_rs256_sub_01",
        email: "apple.global@privaterelay.appleid.com",
        email_verified: true,
        nonce: sha256HexSync("raw_nonce_abc"),
        exp: expSec,
      });

      // Valid RS256 JWT + hashed nonce -> 200
      const okRes = await runtime.app.request("http://127.0.0.1/v2/auth/apple", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identity_token: validAppleJwt,
          authorization_code: "apple_code_1",
          nonce: "raw_nonce_abc",
        }),
      });
      expect(okRes.status).toBe(200);
      const okJson = (await okRes.json()) as {
        is_new_account: boolean;
        account: { account_id: string; home_region: string; tier: string };
      };
      expect(okJson.is_new_account).toBe(true);
      expect(okJson.account.home_region).toBe("Global-Region");
      expect(okJson.account.tier).toBe("FREE");

      // Tampered signature -> 401 AUTH_REJECTED
      const parts = validAppleJwt.split(".");
      const tamperedJwt = `${parts[0]}.${parts[1]}.${parts[2]?.slice(0, -4)}AAAA`;
      const tamperedRes = await runtime.app.request("http://127.0.0.1/v2/auth/apple", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identity_token: tamperedJwt,
          authorization_code: "apple_code_bad_sig",
        }),
      });
      expect(tamperedRes.status).toBe(401);

      // Wrong audience -> 401 AUTH_REJECTED
      const wrongAudJwt = signJwt({
        iss: "https://appleid.apple.com",
        aud: "com.other.evil.app",
        sub: "apple_rs256_sub_01",
        exp: expSec,
      });
      const wrongAudRes = await runtime.app.request("http://127.0.0.1/v2/auth/apple", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identity_token: wrongAudJwt,
          authorization_code: "apple_code_bad_aud",
        }),
      });
      expect(wrongAudRes.status).toBe(401);

      // Wrong nonce -> 401 AUTH_REJECTED
      const wrongNonceRes = await runtime.app.request("http://127.0.0.1/v2/auth/apple", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identity_token: validAppleJwt,
          authorization_code: "apple_code_bad_nonce",
          nonce: "different_nonce_xyz",
        }),
      });
      expect(wrongNonceRes.status).toBe(401);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("verifies Google RS256 JWKS, merges only when email_verified=true, blocks CN-Region, and isolates unverified emails", async () => {
    const dataDir = makeTempDir("pcr-global-google-jwks-");
    const fakeNowMs = 1_800_000_000_000;
    const { jwkWithKid, signJwt } = createRs256Signer();
    const mockFetch = buildMockOAuthFetch(jwkWithKid);
    const oidcAuthConfig = {
      enforceOidcSignature: true,
      googleJwksUrl: "https://mock-google.example.test/certs",
      googleAudiences: ["google-ios-client-id"],
    };

    try {
      const runtime1 = createBffRuntime({
        dynamicRegionRouting: true,
        dataDir,
        nowEpochMs: () => fakeNowMs,
        fetchImpl: mockFetch,
        oidcAuthConfig,
      });

      // Seed existing email OTP account in Global-Region
      const otpSend = await runtime1.app.request("http://127.0.0.1/v2/auth/email-code/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: "linked.global@example.com", home_region: "Global-Region" }),
      });
      const devCode = ((await otpSend.json()) as { dev_preview_code: string }).dev_preview_code;
      const otpVerify = await runtime1.app.request("http://127.0.0.1/v2/auth/email-code/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "linked.global@example.com",
          code: devCode,
          home_region: "Global-Region",
        }),
      });
      expect(otpVerify.status).toBe(200);
      const otpAccountId = ((await otpVerify.json()) as { account: { account_id: string } }).account
        .account_id;

      // Verified Google OIDC token with same email -> merges onto existing Global account
      const expSec = Math.floor(fakeNowMs / 1000) + 600;
      const verifiedGoogleJwt = signJwt({
        iss: "https://accounts.google.com",
        aud: "google-ios-client-id",
        sub: "google_sub_verified_777",
        email: "linked.global@example.com",
        email_verified: true,
        name: "Linked Google User",
        exp: expSec,
      });
      const mergedRes = await runtime1.app.request("http://127.0.0.1/v2/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id_token: verifiedGoogleJwt }),
      });
      expect(mergedRes.status).toBe(200);
      const mergedJson = (await mergedRes.json()) as {
        is_new_account: boolean;
        account: { account_id: string };
      };
      expect(mergedJson.is_new_account).toBe(false);
      expect(mergedJson.account.account_id).toBe(otpAccountId);

      // Restart and re-login with Google sub -> still resolves the same merged account
      const runtime2 = createBffRuntime({
        dynamicRegionRouting: true,
        dataDir,
        nowEpochMs: () => fakeNowMs,
        fetchImpl: mockFetch,
        oidcAuthConfig,
      });
      const repeatRes = await runtime2.app.request("http://127.0.0.1/v2/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id_token: verifiedGoogleJwt }),
      });
      expect(repeatRes.status).toBe(200);
      expect(
        ((await repeatRes.json()) as { account: { account_id: string } }).account.account_id,
      ).toBe(otpAccountId);

      // Unverified email claim on another Google sub -> must NOT merge or hijack existing account
      const unverifiedGoogleJwt = signJwt({
        iss: "https://accounts.google.com",
        aud: "google-ios-client-id",
        sub: "google_sub_unverified_888",
        email: "linked.global@example.com",
        email_verified: false,
        exp: expSec,
      });
      const unverifiedRes = await runtime2.app.request("http://127.0.0.1/v2/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id_token: unverifiedGoogleJwt }),
      });
      expect(unverifiedRes.status).toBe(200);
      const unverifiedJson = (await unverifiedRes.json()) as {
        is_new_account: boolean;
        account: { account_id: string; email: string };
      };
      expect(unverifiedJson.is_new_account).toBe(true);
      expect(unverifiedJson.account.account_id).not.toBe(otpAccountId);

      // Explicit CN-Region request -> 403 PROVIDER_UNAVAILABLE_IN_REGION
      const cnBlocked = await runtime2.app.request("http://127.0.0.1/v2/auth/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id_token: verifiedGoogleJwt, home_region: "CN-Region" }),
      });
      expect(cnBlocked.status).toBe(403);
      expect(((await cnBlocked.json()) as { error_code: string }).error_code).toBe(
        "PROVIDER_UNAVAILABLE_IN_REGION",
      );
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("supports X OAuth PKCE code exchange without retaining X token, serves auth-config bootstrap, and completes Global E2E lifecycle", async () => {
    const dataDir = makeTempDir("pcr-global-x-e2e-");
    const fakeNowMs = Date.now();
    const { jwkWithKid } = createRs256Signer();
    const mockFetch = buildMockOAuthFetch(jwkWithKid);
    const oidcAuthConfig = {
      xTokenUrl: "https://mock-x.example.test/2/oauth2/token",
      xUserInfoUrl: "https://mock-x.example.test/2/users/me",
      xClientId: "x-client-global-test",
    };

    try {
      const runtime = createBffRuntime({
        dynamicRegionRouting: true,
        dataDir,
        orchestratorUrl: "http://127.0.0.1:9",
        primaryTtsProvider: new MockTtsProvider({ name: "mock-p", latencyMs: 1 }),
        secondaryTtsProvider: new MockTtsProvider({ name: "mock-s", latencyMs: 1 }),
        nowEpochMs: () => fakeNowMs,
        fetchImpl: mockFetch,
        oidcAuthConfig,
      });

      // Regional auth bootstrap config (both Global-Region and CN-Region, allow_region_switch: false)
      const globalCfgRes = await runtime.app.request(
        "http://127.0.0.1/v2/bootstrap/auth-config?region=Global-Region",
      );
      expect(globalCfgRes.status).toBe(200);
      expect(await globalCfgRes.json()).toEqual({
        region_code: "Global-Region",
        auth_providers: ["apple", "google", "x", "email_code"],
        email_code_resend_cooldown_sec: 120,
        email_code_ttl_sec: 300,
        allow_region_switch: false,
      });

      const cnCfgRes = await runtime.app.request(
        "http://127.0.0.1/v2/bootstrap/auth-config?region=CN-Region",
      );
      expect(cnCfgRes.status).toBe(200);
      expect(await cnCfgRes.json()).toEqual({
        region_code: "CN-Region",
        auth_providers: ["apple", "wechat", "phone_code"],
        phone_code_resend_cooldown_sec: 120,
        phone_code_ttl_sec: 300,
        allow_region_switch: false,
      });

      // X PKCE blocked for CN-Region
      const xCnRes = await runtime.app.request("http://127.0.0.1/v2/auth/x", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          authorization_code: "x_valid_code",
          code_verifier: "verifier_1234567890_abcdef",
          redirect_uri: "pcr://oauth/x",
          home_region: "CN-Region",
        }),
      });
      expect(xCnRes.status).toBe(403);

      // X PKCE invalid code rejected with 401
      const xBadRes = await runtime.app.request("http://127.0.0.1/v2/auth/x", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          authorization_code: "x_bad_code",
          code_verifier: "verifier_1234567890_abcdef",
          redirect_uri: "pcr://oauth/x",
        }),
      });
      expect(xBadRes.status).toBe(401);

      // Valid X PKCE login -> creates Global account, never stores X access_token on disk
      const xOkRes = await runtime.app.request("http://127.0.0.1/v2/auth/x", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          authorization_code: "x_valid_code",
          code_verifier: "verifier_1234567890_abcdef",
          redirect_uri: "pcr://oauth/x",
        }),
      });
      expect(xOkRes.status).toBe(200);
      const xJson = (await xOkRes.json()) as {
        is_new_account: boolean;
        account: { account_id: string; display_name: string; home_region: string; tier: string };
        session: { access_token: string; hmac_signing_key: string };
      };
      expect(xJson.is_new_account).toBe(true);
      expect(xJson.account.display_name).toBe("Global X Listener");
      expect(xJson.account.home_region).toBe("Global-Region");
      expect(xJson.account.tier).toBe("FREE");

      const rawDisk = fs.readFileSync(path.join(dataDir, "users.json"), "utf8");
      expect(rawDisk).not.toContain("x_ephemeral_secret_tok_98765");
      expect(rawDisk).toContain('"provider": "x"');

      // X account -> /v2/account/me -> /v2/streams/orchestrate -> DELETE /v2/account/erasure
      const meRes = await runtime.app.request("http://127.0.0.1/v2/account/me", {
        headers: {
          Authorization: `Bearer ${xJson.session.access_token}`,
          "X-Region-Code": "Global-Region",
        },
      });
      expect(meRes.status).toBe(200);

      const postText = "Testing full Global edition pipeline from X OAuth login.";
      const streamBody = JSON.stringify({
        post_id: "p_global_x_e2e_1",
        source_domain: "www.reddit.com",
        client_cache_domain: "PRIVATE",
        language_prefs: {
          target_lang: "en-US",
          passthrough_langs: ["en-US"],
          per_post_override: "AUTO",
        },
        director_prefs: {
          mode: "ROUNDTABLE",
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
            unit_id: "u_gx_1",
            unit_kind: "POST_BODY",
            author_id: "op_gx",
            is_anonymous: false,
            parent_id: null,
            lineage_degraded: false,
            media_only_type: "NONE",
            upvotes: 10,
            published_offset_hours: 0,
            clean_text: postText,
            text_sha256: computeUnitSha256("u_gx_1", "op_gx", postText),
          },
        ],
      });
      const streamSigned = await createSignedOrchestrateHeaders({
        method: "POST",
        path: "/v2/streams/orchestrate",
        regionCode: "Global-Region",
        bodyText: streamBody,
        userId: xJson.account.account_id,
        homeRegion: "Global-Region",
        subscriptionTier: "FREE",
        timestampSec: Math.floor(fakeNowMs / 1000),
        hmacSecret: xJson.session.hmac_signing_key,
      });
      const streamRes = await runtime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
        method: "POST",
        headers: { ...streamSigned, Authorization: `Bearer ${xJson.session.access_token}` },
        body: streamBody,
      });
      expect(streamRes.status).toBe(200);
      const sseText = await streamRes.text();
      expect(sseText).toContain("event: session_meta");
      expect(sseText).toContain("event: utterance_ready");

      const eraseSigned = await createSignedOrchestrateHeaders({
        method: "DELETE",
        path: "/v2/account/erasure",
        regionCode: "Global-Region",
        bodyText: "",
        userId: xJson.account.account_id,
        homeRegion: "Global-Region",
        subscriptionTier: "FREE",
        timestampSec: Math.floor(fakeNowMs / 1000),
        hmacSecret: xJson.session.hmac_signing_key,
      });
      const eraseRes = await runtime.app.request("http://127.0.0.1/v2/account/erasure", {
        method: "DELETE",
        headers: { ...eraseSigned, Authorization: `Bearer ${xJson.session.access_token}` },
      });
      expect(eraseRes.status).toBe(200);

      const meAfterErase = await runtime.app.request("http://127.0.0.1/v2/account/me", {
        headers: {
          Authorization: `Bearer ${xJson.session.access_token}`,
          "X-Region-Code": "Global-Region",
        },
      });
      expect(meAfterErase.status).toBe(401);
      expect(((await meAfterErase.json()) as { error_code: string }).error_code).toBe(
        "ACCOUNT_ERASED",
      );
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
