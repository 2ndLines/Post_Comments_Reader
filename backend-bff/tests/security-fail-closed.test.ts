import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  DEFAULT_REGION_AUTH_SECRETS,
  DEFAULT_REGION_HMAC_SECRETS,
  MockTtsProvider,
  PersistentUserWorkspaceStore,
  createSignedOrchestrateHeaders,
  resolveOidcAuthRuntimeConfig,
  signTestAuthToken,
} from "../src/adapters/local";
import { resolveOpsRoutesEnabledFromEnv } from "../src/adapters/local/ops-routes";
import { computeUnitSha256 } from "../src/domain/sha256";
import { createBffRuntime } from "../src/index";
import { createBffServer, validateProductionStartupEnv } from "../src/server";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function listFilesRecursively(dirPath: string): string[] {
  if (!fs.existsSync(dirPath)) {
    return [];
  }
  const results: string[] = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursively(full));
    } else {
      results.push(full);
    }
  }
  return results;
}

function buildValidProductionEnv(
  overrides?: Record<string, string | undefined>,
): NodeJS.ProcessEnv {
  return {
    NODE_ENV: "production",
    PCR_DEPLOY_REGION: "Global-Region",
    PCR_AUTH_SECRET_GLOBAL: "prod_global_auth_secret_9f8e7d6c5b4a3210",
    PCR_HMAC_SECRET_GLOBAL: "prod_global_hmac_secret_1a2b3c4d5e6f7890",
    PCR_PRIVATE_URL_SIGNING_SECRET: "prod_private_slice_secret_abcdef0123456789",
    PCR_ORCHESTRATOR_URL: "http://backend-orchestrator:8788",
    ...overrides,
  };
}

function buildTestOrchestrateBody(params: {
  readonly postId: string;
  readonly sourceDomain: string;
  readonly cacheDomain: "PUBLIC" | "PRIVATE";
  readonly targetLang: "zh-CN" | "en-US";
  readonly passthroughLangs: readonly ("zh-CN" | "en-US")[];
  readonly mainText: string;
  readonly commentText?: string;
}): string {
  const units: Array<{
    readonly unit_id: string;
    readonly unit_kind: "POST_BODY" | "COMMENT";
    readonly author_id: string;
    readonly is_anonymous: boolean;
    readonly parent_id: string | null;
    readonly lineage_degraded: boolean;
    readonly media_only_type: "NONE";
    readonly upvotes: number;
    readonly published_offset_hours: number;
    readonly clean_text: string;
    readonly text_sha256: string;
  }> = [
    {
      unit_id: "u_main",
      unit_kind: "POST_BODY",
      author_id: "op_author",
      is_anonymous: false,
      parent_id: null,
      lineage_degraded: false,
      media_only_type: "NONE",
      upvotes: 100,
      published_offset_hours: 0,
      clean_text: params.mainText,
      text_sha256: computeUnitSha256("u_main", "op_author", params.mainText),
    },
  ];
  if (params.commentText !== undefined) {
    units.push({
      unit_id: "u_cmt_1",
      unit_kind: "COMMENT",
      author_id: "cmt_author",
      is_anonymous: false,
      parent_id: "u_main",
      lineage_degraded: false,
      media_only_type: "NONE",
      upvotes: 42,
      published_offset_hours: 1,
      clean_text: params.commentText,
      text_sha256: computeUnitSha256("u_cmt_1", "cmt_author", params.commentText),
    });
  }
  return JSON.stringify({
    post_id: params.postId,
    source_domain: params.sourceDomain,
    client_cache_domain: params.cacheDomain,
    language_prefs: {
      target_lang: params.targetLang,
      passthrough_langs: [...params.passthroughLangs],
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
    units,
  });
}

function expectThrowsWithMessage(fn: () => unknown, expectedFragment: string): void {
  let caught: unknown = null;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).not.toBeNull();
  const msg = caught instanceof Error ? caught.message : String(caught);
  expect(msg).toContain(expectedFragment);
}

describe("P0 Production Fail-Closed Startup & Env Hardening", () => {
  it("refuses to start in production when ops routes, disabled OIDC, dev email code, or default secrets are configured", () => {
    expectThrowsWithMessage(
      () => validateProductionStartupEnv(buildValidProductionEnv({ PCR_ENABLE_OPS_ROUTES: "1" })),
      "PCR_ENABLE_OPS_ROUTES",
    );

    expectThrowsWithMessage(
      () => validateProductionStartupEnv(buildValidProductionEnv({ PCR_OIDC_JWKS_VERIFY: "0" })),
      "PCR_OIDC_JWKS_VERIFY",
    );

    expectThrowsWithMessage(
      () =>
        validateProductionStartupEnv(buildValidProductionEnv({ PCR_DEV_EXPOSE_EMAIL_CODE: "1" })),
      "PCR_DEV_EXPOSE_EMAIL_CODE",
    );

    expectThrowsWithMessage(
      () => validateProductionStartupEnv(buildValidProductionEnv({ PCR_STOREKIT_JWS_VERIFY: "0" })),
      "PCR_STOREKIT_JWS_VERIFY",
    );

    expectThrowsWithMessage(
      () => validateProductionStartupEnv(buildValidProductionEnv({ PCR_AUTH_SECRET_GLOBAL: "" })),
      "PCR_AUTH_SECRET",
    );

    expectThrowsWithMessage(
      () =>
        validateProductionStartupEnv(
          buildValidProductionEnv({
            PCR_AUTH_SECRET_GLOBAL: DEFAULT_REGION_AUTH_SECRETS["Global-Region"],
          }),
        ),
      "PCR_AUTH_SECRET",
    );

    expectThrowsWithMessage(
      () =>
        validateProductionStartupEnv(
          buildValidProductionEnv({
            PCR_HMAC_SECRET_GLOBAL: DEFAULT_REGION_HMAC_SECRETS["Global-Region"],
          }),
        ),
      "PCR_HMAC_SECRET",
    );

    expectThrowsWithMessage(
      () =>
        validateProductionStartupEnv(
          buildValidProductionEnv({
            PCR_PRIVATE_URL_SIGNING_SECRET: "pcr_private_slice_url_secret_v26",
          }),
        ),
      "PCR_PRIVATE_URL_SIGNING_SECRET",
    );

    const validated = validateProductionStartupEnv(buildValidProductionEnv());
    expect(validated.isProduction).toBe(true);
    expect(validated.enableOpsRoutes).toBe(false);
    expect(validated.enforceOidcSignature).toBe(true);
    expect(validated.enforceStoreKitJwsSignature).toBe(true);
    expect(validated.exposeDevVerificationCode).toBe(false);
    expect(validated.dynamicRegionRouting).toBe(false);
    expect(validated.authSecrets["Global-Region"]).toBe("prod_global_auth_secret_9f8e7d6c5b4a3210");
  });

  it("hardens ops-routes, oidc-jwks, StoreKit JWS, dev email code, createBffServer overrides, and docker-compose defaults for production fail-closed safety", async () => {
    expect(resolveOpsRoutesEnabledFromEnv({ NODE_ENV: "production" })).toBe(false);
    expect(
      resolveOpsRoutesEnabledFromEnv({ NODE_ENV: "production", PCR_ENABLE_OPS_ROUTES: "1" }),
    ).toBe(false);

    const prodOidcOmitted = resolveOidcAuthRuntimeConfig(undefined, { NODE_ENV: "production" });
    expect(prodOidcOmitted.enforceOidcSignature).toBe(true);
    const prodOidcDisabled = resolveOidcAuthRuntimeConfig(
      { enforceOidcSignature: false },
      { NODE_ENV: "production", PCR_OIDC_JWKS_VERIFY: "0" },
    );
    expect(prodOidcDisabled.enforceOidcSignature).toBe(true);

    const dataDir = makeTempDir("pcr-prod-srv-");
    try {
      expect(() =>
        createBffServer({
          host: "127.0.0.1",
          port: 0,
          dataDir,
          env: buildValidProductionEnv({ PCR_OIDC_JWKS_VERIFY: "0" }),
        }),
      ).toThrow();

      expect(() =>
        createBffServer({
          host: "127.0.0.1",
          port: 0,
          dataDir,
          env: buildValidProductionEnv({ PCR_STOREKIT_JWS_VERIFY: "0" }),
        }),
      ).toThrow();

      const prodEnv = buildValidProductionEnv();
      let prodTtsCalls = 0;
      const prodServer = createBffServer({
        host: "127.0.0.1",
        port: 0,
        dataDir,
        env: prodEnv,
        appConfigOverrides: {
          enableOpsRoutes: true,
          strictProductionFallback: false,
          exposeDevVerificationCode: true,
          oidcAuthConfig: { enforceOidcSignature: false },
          storeKitBillingConfig: { enforceJwsSignature: false },
          fetchImpl: (async () => {
            throw new TypeError("fetch failed: ECONNREFUSED");
          }) as typeof fetch,
          onTtsCalled: () => {
            prodTtsCalls += 1;
          },
        },
      });
      const opsRes = await prodServer.runtime.app.request("http://127.0.0.1/v2/ops/users");
      expect(opsRes.status).toBe(404);

      const unsignedAppleJwt = `${Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url")}.${Buffer.from(JSON.stringify({ sub: "unsigned_sub_01" })).toString("base64url")}.unsigned_sig`;
      const appleRes = await prodServer.runtime.app.request("http://127.0.0.1/v2/auth/apple", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          identity_token: unsignedAppleJwt,
          authorization_code: "code_unsigned",
        }),
      });
      expect(appleRes.status).toBe(401);

      // Production /v2/auth/email-code/send must NEVER leak dev_preview_code even if host NODE_ENV !== production or override tries to enable it
      const sendCodeRes = await prodServer.runtime.app.request(
        "http://127.0.0.1/v2/auth/email-code/send",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            email: "prod-fail-closed@example.com",
            home_region: "Global-Region",
          }),
        },
      );
      expect(sendCodeRes.status).toBe(200);
      const sendCodeJson = (await sendCodeRes.json()) as Record<string, unknown>;
      expect(sendCodeJson.dev_preview_code).toBeUndefined();

      // Production /v2/billing/apple/verify must reject unsigned StoreKit JWS with 401 even if host NODE_ENV !== production or override tries to disable it
      const unsignedStoreKitJws = `${Buffer.from(JSON.stringify({ alg: "ES256" })).toString("base64url")}.${Buffer.from(
        JSON.stringify({
          transactionId: "tx_unsigned_prod_01",
          originalTransactionId: "orig_unsigned_prod_01",
          bundleId: "com.pcr.app",
          productId: "com.pcr.global.plus.monthly",
          purchaseDate: Date.now() - 1000,
          expiresDate: Date.now() + 86_400_000,
        }),
      ).toString("base64url")}.invalid_signature`;
      const billingBody = JSON.stringify({ signed_transaction_jws: unsignedStoreKitJws });
      const prodAuthSecret = prodEnv.PCR_AUTH_SECRET_GLOBAL ?? "";
      const prodHmacSecret = prodEnv.PCR_HMAC_SECRET_GLOBAL ?? "";
      const billingHeaders = await createSignedOrchestrateHeaders({
        method: "POST",
        path: "/v2/billing/apple/verify",
        regionCode: "Global-Region",
        bodyText: billingBody,
        userId: "usr_prod_billing_01",
        homeRegion: "Global-Region",
        subscriptionTier: "FREE",
        authSecret: prodAuthSecret,
        hmacSecret: prodHmacSecret,
      });
      const billingRes = await prodServer.runtime.app.request(
        "http://127.0.0.1/v2/billing/apple/verify",
        {
          method: "POST",
          headers: billingHeaders,
          body: billingBody,
        },
      );
      expect(billingRes.status).toBe(401);

      // Production strictProductionFallback lock must reject unreachable orchestrator with 503 + zero TTS even if override sets false
      const prodStreamBody = buildTestOrchestrateBody({
        postId: "post_prod_lock_strict_fb",
        sourceDomain: "www.reddit.com",
        cacheDomain: "PUBLIC",
        targetLang: "zh-CN",
        passthroughLangs: ["zh-CN"],
        mainText: "生产环境严格禁止绕过审核降级测试正文。",
      });
      const prodStreamHeaders = await createSignedOrchestrateHeaders({
        method: "POST",
        path: "/v2/streams/orchestrate",
        regionCode: "Global-Region",
        bodyText: prodStreamBody,
        userId: "usr_prod_strict_fb",
        homeRegion: "Global-Region",
        subscriptionTier: "PRO",
        authSecret: prodAuthSecret,
        hmacSecret: prodHmacSecret,
      });
      const prodStreamRes = await prodServer.runtime.app.request(
        "http://127.0.0.1/v2/streams/orchestrate",
        {
          method: "POST",
          headers: prodStreamHeaders,
          body: prodStreamBody,
        },
      );
      expect(prodStreamRes.status).toBe(503);
      expect(prodTtsCalls).toBe(0);
      await prodServer.close();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }

    const composePath = path.resolve(process.cwd(), "../docker-compose.yml");
    const composeRaw = fs.readFileSync(composePath, "utf8");
    expect(composeRaw).not.toContain("PCR_ENABLE_OPS_ROUTES:-1");
    expect(composeRaw).not.toContain("PCR_OIDC_JWKS_VERIFY:-0");
    expect(composeRaw).not.toContain("PCR_DEV_EXPOSE_EMAIL_CODE:-1");
    expect(composeRaw).not.toContain("PCR_STOREKIT_JWS_VERIFY:-0");
    expect(composeRaw).toContain("PCR_STOREKIT_JWS_VERIFY: ${PCR_STOREKIT_JWS_VERIFY:-}");
  });
});

describe("P1 Private Session Audio Isolation (Zero Long-Term Workspace Copy)", () => {
  it("never persists plaintext PRIVATE audio in workspace across active session, completion, TTL expiry, and restart", async () => {
    const dataDir = makeTempDir("pcr-priv-iso-ws-");
    let nowMs = 1_800_000_000_000;
    try {
      const runtime1 = createBffRuntime({
        deployRegion: "Global-Region",
        dataDir,
        nowEpochMs: () => nowMs,
        runtimeParamsOverrides: { synthesis: { t_priv_ttl_min: 5 } },
        primaryTtsProvider: new MockTtsProvider({ name: "mock-priv-p", fixedDurationMs: 1000 }),
        secondaryTtsProvider: new MockTtsProvider({ name: "mock-priv-s", fixedDurationMs: 1000 }),
      });

      const bodyText = buildTestOrchestrateBody({
        postId: "post_private_no_ws_01",
        sourceDomain: "www.zhihu.com",
        cacheDomain: "PRIVATE",
        targetLang: "zh-CN",
        passthroughLangs: ["zh-CN"],
        mainText: "私有登录帖子正文，严禁在长期工作区留存明文音频副本。",
      });
      const headers = await createSignedOrchestrateHeaders({
        method: "POST",
        path: "/v2/streams/orchestrate",
        regionCode: "Global-Region",
        bodyText,
        userId: "usr_priv_iso_1",
        homeRegion: "Global-Region",
        subscriptionTier: "PRO",
        timestampSec: Math.floor(nowMs / 1000),
      });

      const res = await runtime1.app.request("http://127.0.0.1/v2/streams/orchestrate", {
        method: "POST",
        headers,
        body: bodyText,
      });
      expect(res.status).toBe(200);
      const sseText = await res.text();
      expect(sseText).toContain('"effective_cache_domain":"PRIVATE"');

      const taskMatch = /"ephemeral_task_id":"([^"]+)"/.exec(sseText);
      const taskId = taskMatch?.[1] ?? "";
      expect(taskId.length).toBeGreaterThan(4);

      const urlMatch = /"stream_url":"([^"]+)"/.exec(sseText);
      const privateStreamUrl = urlMatch?.[1] ?? "";
      expect(privateStreamUrl).toContain("/v2/streams/audio/private/");

      const userAudioFiles = listFilesRecursively(path.join(dataDir, "user-audio"));
      expect(userAudioFiles).toEqual([]);

      const wsRes = await runtime1.app.request(
        "http://127.0.0.1/v2/ops/users/usr_priv_iso_1/workspace",
      );
      if (wsRes.status === 200) {
        const wsJson = (await wsRes.json()) as {
          posts: Array<{ post_id: string; audio_slices: unknown[] }>;
        };
        const privPost = wsJson.posts.find((p) => p.post_id === "post_private_no_ws_01");
        expect(privPost).toBeUndefined();
      }

      const parsedUrl = new URL(privateStreamUrl);
      const completeHeaders = await createSignedOrchestrateHeaders({
        method: "POST",
        path: `/v2/streams/${taskId}/complete`,
        regionCode: "Global-Region",
        bodyText: "",
        userId: "usr_priv_iso_1",
        homeRegion: "Global-Region",
        subscriptionTier: "PRO",
        timestampSec: Math.floor(nowMs / 1000),
      });
      const completeRes = await runtime1.app.request(
        `http://127.0.0.1/v2/streams/${taskId}/complete`,
        { method: "POST", headers: completeHeaders },
      );
      expect(completeRes.status).toBe(200);

      const afterCompleteSlice = await runtime1.app.request(
        `http://127.0.0.1${parsedUrl.pathname}${parsedUrl.search}`,
        { headers: { Authorization: headers.Authorization } },
      );
      expect(afterCompleteSlice.status).toBe(404);
      expect(listFilesRecursively(path.join(dataDir, "user-audio"))).toEqual([]);

      nowMs += 10 * 60_000;
      const runtime2 = createBffRuntime({
        deployRegion: "Global-Region",
        dataDir,
        nowEpochMs: () => nowMs,
      });
      const afterRestartSlice = await runtime2.app.request(
        `http://127.0.0.1${parsedUrl.pathname}${parsedUrl.search}`,
        { headers: { Authorization: headers.Authorization } },
      );
      expect(afterRestartSlice.status).toBe(404);
      expect(listFilesRecursively(path.join(dataDir, "user-audio"))).toEqual([]);

      // Direct store call with PRIVATE must also refuse to persist plaintext audio bytes
      const directStore = new PersistentUserWorkspaceStore(dataDir, () => nowMs);
      const rec = directStore.recordSynthesizedPost({
        accountId: "usr_priv_iso_2",
        postId: "post_direct_priv",
        sourceDomain: "www.zhihu.com",
        cacheDomain: "PRIVATE",
        lines: [
          {
            line_seq: 1,
            utterance_id: "utt_1",
            utterance_kind: "SAME_LANG_VERBATIM",
            voice_slot: "OP_DEDICATED",
            emotion: "NEUTRAL",
            pause_before_ms: 200,
            display_text: "私有直接写入检查。",
          },
        ],
        slices: [
          {
            line_seq: 1,
            utterance_id: "utt_1",
            voice_slot: "OP_DEDICATED",
            voice_used: "voice_a",
            provider_used: "mock",
            mime_type: "audio/wav",
            duration_ms: 1000,
            audio_bytes: new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4]),
            cache_hit: false,
            cost_cny: 0,
          },
        ],
      });
      expect(rec.audio_slices).toEqual([]);
      expect(listFilesRecursively(path.join(dataDir, "user-audio"))).toEqual([]);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("sanitizes legacy PRIVATE workspace audio on load, purges on PUBLIC->PRIVATE transition, and leaves zero copies after TTL expiry without /complete", async () => {
    const dataDir = makeTempDir("pcr-priv-legacy-ttl-");
    let nowMs = 1_800_100_000_000;
    try {
      // (a) Pre-seed legacy PRIVATE workspace record + disk audio file -> sanitized on load + purgeLegacyPrivateAudioSlices returns exact count
      const accountId = "usr_legacy_priv";
      const legacyKey1 = "aud_legacy_priv_s1_1";
      const legacyKey2 = "aud_legacy_priv_s2_2";
      const accountAudioDir = path.join(dataDir, "user-audio", accountId);
      fs.mkdirSync(accountAudioDir, { recursive: true });
      const legacyFile1 = path.join(accountAudioDir, `${legacyKey1}.bin`);
      const legacyFile2 = path.join(accountAudioDir, `${legacyKey2}.bin`);
      fs.writeFileSync(legacyFile1, Buffer.from("RIFFlegacy1"));
      fs.writeFileSync(legacyFile2, Buffer.from("RIFFlegacy2"));

      const legacyWorkspaceJson = {
        version: 2,
        retention_hours: 168,
        policy_updated_at_ms: nowMs,
        workspaces: {
          [accountId]: [
            {
              post_id: "post_legacy_priv_01",
              source_url: "https://www.zhihu.com/question/999",
              source_domain: "www.zhihu.com",
              title: "Legacy Private Post",
              cache_domain: "PRIVATE",
              status: "AUDIO_READY",
              created_at_ms: nowMs - 1000,
              updated_at_ms: nowMs - 1000,
              expires_at_ms: nowMs + 86_400_000,
              parsed_units: [],
              parsed_summary: null,
              script_lines: [],
              audio_slices: [
                {
                  line_seq: 1,
                  utterance_id: "utt_1",
                  voice_slot: "OP_DEDICATED",
                  voice_used: "voice_a",
                  provider_used: "mock",
                  mime_type: "audio/wav",
                  duration_ms: 1000,
                  audio_bytes: 11,
                  cache_hit: false,
                  cost_cny: 0,
                  audio_file_key: legacyKey1,
                  synthesized_at_ms: nowMs - 1000,
                },
                {
                  line_seq: 2,
                  utterance_id: "utt_2",
                  voice_slot: "NETIZEN_SLOT_1",
                  voice_used: "voice_b",
                  provider_used: "mock",
                  mime_type: "audio/wav",
                  duration_ms: 1000,
                  audio_bytes: 11,
                  cache_hit: false,
                  cost_cny: 0,
                  audio_file_key: legacyKey2,
                  synthesized_at_ms: nowMs - 1000,
                },
              ],
            },
          ],
        },
      };
      const wsPath = path.join(dataDir, "user_workspaces.json");
      fs.writeFileSync(wsPath, JSON.stringify(legacyWorkspaceJson, null, 2));

      const store = new PersistentUserWorkspaceStore(dataDir, () => nowMs);
      const loadedPost = store.getPost(accountId, "post_legacy_priv_01");
      expect(loadedPost).not.toBeNull();
      expect(loadedPost?.audio_slices).toEqual([]);
      expect(fs.existsSync(legacyFile1)).toBe(false);
      expect(fs.existsSync(legacyFile2)).toBe(false);
      expect(store.readAudioSliceBytes(accountId, legacyKey1)).toBeNull();
      expect(store.purgeLegacyPrivateAudioSlices()).toEqual({
        purged_posts: 0,
        removed_audio_files: 0,
      });

      // Re-seed legacy JSON + disk files after boot and invoke purgeLegacyPrivateAudioSlices() explicitly -> exact counts
      fs.writeFileSync(legacyFile1, Buffer.from("RIFFlegacy1"));
      fs.writeFileSync(legacyFile2, Buffer.from("RIFFlegacy2"));
      fs.writeFileSync(wsPath, JSON.stringify(legacyWorkspaceJson, null, 2));
      const purgeRes = store.purgeLegacyPrivateAudioSlices();
      expect(purgeRes).toEqual({ purged_posts: 1, removed_audio_files: 2 });
      expect(fs.existsSync(legacyFile1)).toBe(false);
      expect(fs.existsSync(legacyFile2)).toBe(false);
      expect(store.purgeLegacyPrivateAudioSlices()).toEqual({
        purged_posts: 0,
        removed_audio_files: 0,
      });

      // (b) PUBLIC post with persisted audio slices transitioned to PRIVATE via ingestExtractedPost & upsertPostScript deletes disk audio immediately
      const pubPostA = store.recordSynthesizedPost({
        accountId,
        postId: "post_pub_to_priv_ingest",
        sourceUrl: "https://www.reddit.com/r/tech/comments/abc123/transition_ingest",
        sourceDomain: "www.reddit.com",
        cacheDomain: "PUBLIC",
        lines: [
          {
            line_seq: 1,
            utterance_id: "utt_pub_1",
            utterance_kind: "SAME_LANG_VERBATIM",
            voice_slot: "OP_DEDICATED",
            emotion: "NEUTRAL",
            pause_before_ms: 200,
            display_text: "公开贴文音频切片。",
          },
        ],
        slices: [
          {
            line_seq: 1,
            utterance_id: "utt_pub_1",
            voice_slot: "OP_DEDICATED",
            voice_used: "voice_a",
            provider_used: "mock",
            mime_type: "audio/wav",
            duration_ms: 1000,
            audio_bytes: new Uint8Array([82, 73, 70, 70, 9, 8, 7, 6]),
            cache_hit: false,
            cost_cny: 0,
          },
        ],
      });
      expect(pubPostA.audio_slices.length).toBe(1);
      const keyA = pubPostA.audio_slices[0]?.audio_file_key ?? "";
      expect(fs.existsSync(path.join(accountAudioDir, `${keyA}.bin`))).toBe(true);

      const ingestedPriv = store.ingestExtractedPost(
        accountId,
        {
          source_url: "https://www.reddit.com/r/tech/comments/abc123/transition_ingest",
          cache_domain: "PRIVATE",
          merge_mode: "REPLACE",
          units: [
            {
              unit_id: "u_ing_1",
              unit_kind: "POST_BODY",
              author_label: "op",
              is_op: true,
              parent_id: null,
              depth: 0,
              published_offset_hours: 0,
              raw_text: "切换为私有后的正文。",
              has_image: false,
            },
          ],
        },
        "PRIVATE",
        "trc_ing_priv_01",
      );
      expect(ingestedPriv.ok).toBe(true);
      if (ingestedPriv.ok) {
        expect(ingestedPriv.value.cache_domain).toBe("PRIVATE");
        expect(ingestedPriv.value.audio_slices).toEqual([]);
      }
      expect(fs.existsSync(path.join(accountAudioDir, `${keyA}.bin`))).toBe(false);
      expect(store.readAudioSliceBytes(accountId, keyA)).toBeNull();

      const pubPostB = store.recordSynthesizedPost({
        accountId,
        postId: "post_pub_to_priv_script",
        sourceUrl: "https://www.reddit.com/r/tech/comments/xyz987/transition_script",
        sourceDomain: "www.reddit.com",
        cacheDomain: "PUBLIC",
        lines: [
          {
            line_seq: 1,
            utterance_id: "utt_pub_2",
            utterance_kind: "SAME_LANG_VERBATIM",
            voice_slot: "OP_DEDICATED",
            emotion: "NEUTRAL",
            pause_before_ms: 200,
            display_text: "脚本切换为私有的公开贴文。",
          },
        ],
        slices: [
          {
            line_seq: 1,
            utterance_id: "utt_pub_2",
            voice_slot: "OP_DEDICATED",
            voice_used: "voice_a",
            provider_used: "mock",
            mime_type: "audio/wav",
            duration_ms: 1000,
            audio_bytes: new Uint8Array([82, 73, 70, 70, 5, 4, 3, 2]),
            cache_hit: false,
            cost_cny: 0,
          },
        ],
      });
      expect(pubPostB.audio_slices.length).toBe(1);
      const keyB = pubPostB.audio_slices[0]?.audio_file_key ?? "";
      expect(fs.existsSync(path.join(accountAudioDir, `${keyB}.bin`))).toBe(true);

      const upsertedPriv = store.upsertPostScript(
        accountId,
        "post_pub_to_priv_script",
        {
          cache_domain: "PRIVATE",
          lines: [
            {
              line_seq: 1,
              utterance_id: "utt_pub_2",
              utterance_kind: "SAME_LANG_VERBATIM",
              voice_slot: "OP_DEDICATED",
              emotion: "NEUTRAL",
              pause_before_ms: 200,
              display_text: "脚本切换为私有的公开贴文。",
            },
          ],
        },
        "PRIVATE",
      );
      expect(upsertedPriv.cache_domain).toBe("PRIVATE");
      expect(upsertedPriv.audio_slices).toEqual([]);
      expect(fs.existsSync(path.join(accountAudioDir, `${keyB}.bin`))).toBe(false);
      expect(store.readAudioSliceBytes(accountId, keyB)).toBeNull();

      // (c) Without calling /complete, advance clock past t_priv_ttl_min and restart -> zero readable PRIVATE copies
      const ttlDataDir = makeTempDir("pcr-priv-ttl-only-");
      try {
        const rtBefore = createBffRuntime({
          deployRegion: "Global-Region",
          dataDir: ttlDataDir,
          nowEpochMs: () => nowMs,
          runtimeParamsOverrides: { synthesis: { t_priv_ttl_min: 5 } },
          primaryTtsProvider: new MockTtsProvider({ name: "mock-ttl-p", fixedDurationMs: 1000 }),
          secondaryTtsProvider: new MockTtsProvider({ name: "mock-ttl-s", fixedDurationMs: 1000 }),
        });
        const bodyText = buildTestOrchestrateBody({
          postId: "post_priv_ttl_no_complete",
          sourceDomain: "www.zhihu.com",
          cacheDomain: "PRIVATE",
          targetLang: "zh-CN",
          passthroughLangs: ["zh-CN"],
          mainText: "未调用 complete 接口的私有会话，超时与重启后必须无任何可读音频。",
        });
        const hdrs = await createSignedOrchestrateHeaders({
          method: "POST",
          path: "/v2/streams/orchestrate",
          regionCode: "Global-Region",
          bodyText,
          userId: "usr_priv_ttl_only",
          homeRegion: "Global-Region",
          subscriptionTier: "PRO",
          timestampSec: Math.floor(nowMs / 1000),
        });
        const streamRes = await rtBefore.app.request("http://127.0.0.1/v2/streams/orchestrate", {
          method: "POST",
          headers: hdrs,
          body: bodyText,
        });
        expect(streamRes.status).toBe(200);
        const sse = await streamRes.text();
        const urlMatch = /"stream_url":"([^"]+)"/.exec(sse);
        const privUrl = new URL(urlMatch?.[1] ?? "");

        // Readable before TTL expiry
        const activeSlice = await rtBefore.app.request(
          `http://127.0.0.1${privUrl.pathname}${privUrl.search}`,
          { headers: { Authorization: hdrs.Authorization } },
        );
        expect(activeSlice.status).toBe(200);
        expect(listFilesRecursively(path.join(ttlDataDir, "user-audio"))).toEqual([]);

        // Advance clock past 5m TTL without calling /complete -> expired in-process AND after restart
        nowMs += 6 * 60_000;
        const expiredInProcess = await rtBefore.app.request(
          `http://127.0.0.1${privUrl.pathname}${privUrl.search}`,
          { headers: { Authorization: hdrs.Authorization } },
        );
        expect(expiredInProcess.status).toBe(404);

        const rtAfterRestart = createBffRuntime({
          deployRegion: "Global-Region",
          dataDir: ttlDataDir,
          nowEpochMs: () => nowMs,
        });
        const expiredAfterRestart = await rtAfterRestart.app.request(
          `http://127.0.0.1${privUrl.pathname}${privUrl.search}`,
          { headers: { Authorization: hdrs.Authorization } },
        );
        expect(expiredAfterRestart.status).toBe(404);
        expect(listFilesRecursively(path.join(ttlDataDir, "user-audio"))).toEqual([]);
      } finally {
        fs.rmSync(ttlDataDir, { recursive: true, force: true });
      }
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe("P1 Orchestrator Transport Failure Fallback Compliance Gate", () => {
  it("blocks non-compliant main post and cross-lang fallback with zero TTS calls on transport failure", async () => {
    const failingFetch = (async () => {
      throw new TypeError("fetch failed: ECONNREFUSED");
    }) as typeof fetch;

    let cnTtsCalls = 0;
    const cnRuntime = createBffRuntime({
      deployRegion: "CN-Region",
      orchestratorUrl: "http://127.0.0.1:9",
      fetchImpl: failingFetch,
      onTtsCalled: () => {
        cnTtsCalls += 1;
      },
    });

    const illicitMainBody = buildTestOrchestrateBody({
      postId: "post_cn_illicit_fallback",
      sourceDomain: "www.zhihu.com",
      cacheDomain: "PRIVATE",
      targetLang: "zh-CN",
      passthroughLangs: ["zh-CN"],
      mainText: "这是一篇包含涉政敏感与暴力恐怖违规内容的主帖，必须被合规门禁拦截。",
    });
    const cnHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "CN-Region",
      bodyText: illicitMainBody,
      userId: "usr_cn_guard_1",
      homeRegion: "CN-Region",
      subscriptionTier: "PRO",
    });
    const blockedRes = await cnRuntime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
      method: "POST",
      headers: cnHeaders,
      body: illicitMainBody,
    });
    expect(blockedRes.status).toBe(403);
    const blockedJson = (await blockedRes.json()) as { error_code: string };
    expect(blockedJson.error_code).toBe("MAIN_POST_REGIONAL_COMPLIANCE_BLOCKED");
    expect(cnTtsCalls).toBe(0);

    // Cross-lang request when remote orchestrator transport fails must return explicit degraded error, NOT bypass translation backcheck
    const crossLangBody = buildTestOrchestrateBody({
      postId: "post_cross_lang_fallback",
      sourceDomain: "www.reddit.com",
      cacheDomain: "PUBLIC",
      targetLang: "zh-CN",
      passthroughLangs: ["zh-CN"],
      mainText: "This English post requires verified cross-language translation before TTS.",
    });
    const crossHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "CN-Region",
      bodyText: crossLangBody,
      userId: "usr_cn_guard_2",
      homeRegion: "CN-Region",
      subscriptionTier: "PRO",
    });
    const crossRes = await cnRuntime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
      method: "POST",
      headers: crossHeaders,
      body: crossLangBody,
    });
    expect(crossRes.status).toBe(503);
    const crossJson = (await crossRes.json()) as { error_code: string };
    expect(crossJson.error_code).toBe("ORCHESTRATOR_FALLBACK_CROSS_LANG_UNAVAILABLE");
    expect(cnTtsCalls).toBe(0);

    // Illicit comment is dropped during benign same-lang fallback while benign main post passes
    const mixedBody = buildTestOrchestrateBody({
      postId: "post_cn_mixed_fallback",
      sourceDomain: "www.zhihu.com",
      cacheDomain: "PRIVATE",
      targetLang: "zh-CN",
      passthroughLangs: ["zh-CN"],
      mainText: "商用半自动咖啡机维护实测：定期更换硅胶圈可保持稳定压力。",
      commentText: "这里包含非法赌博与毒品交易引流内容，必须被过滤。",
    });
    const mixedHeaders = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "CN-Region",
      bodyText: mixedBody,
      userId: "usr_cn_guard_3",
      homeRegion: "CN-Region",
      subscriptionTier: "PRO",
    });
    const mixedRes = await cnRuntime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
      method: "POST",
      headers: mixedHeaders,
      body: mixedBody,
    });
    expect(mixedRes.status).toBe(200);
    const mixedSse = await mixedRes.text();
    expect(mixedSse).toContain('"unit_id":"u_main"');
    expect(mixedSse).not.toContain('"unit_id":"u_cmt_1"');
  });

  it("refuses unverified fallback in strict production mode when orchestrator is unreachable", async () => {
    let prodTtsCalls = 0;
    const prodRuntime = createBffRuntime({
      deployRegion: "Global-Region",
      orchestratorUrl: "http://127.0.0.1:9",
      strictProductionFallback: true,
      fetchImpl: (async () => {
        throw new TypeError("fetch failed: ECONNREFUSED");
      }) as typeof fetch,
      onTtsCalled: () => {
        prodTtsCalls += 1;
      },
    });
    const benignBody = buildTestOrchestrateBody({
      postId: "post_prod_outage",
      sourceDomain: "www.reddit.com",
      cacheDomain: "PUBLIC",
      targetLang: "en-US",
      passthroughLangs: ["en-US"],
      mainText: "Benign post that still requires production orchestrator moderation.",
    });
    const headers = await createSignedOrchestrateHeaders({
      method: "POST",
      path: "/v2/streams/orchestrate",
      regionCode: "Global-Region",
      bodyText: benignBody,
      userId: "usr_prod_outage_1",
      homeRegion: "Global-Region",
      subscriptionTier: "PRO",
    });
    const res = await prodRuntime.app.request("http://127.0.0.1/v2/streams/orchestrate", {
      method: "POST",
      headers,
      body: benignBody,
    });
    expect(res.status).toBe(503);
    const body = (await res.json()) as { error_code: string };
    expect(body.error_code).toBe("ORCHESTRATOR_UNAVAILABLE");
    expect(prodTtsCalls).toBe(0);
  });
});

describe("P2 Onboarding Samples Mandatory Bearer + Home-Region Auth Alignment", () => {
  it("rejects unauthenticated (401) and cross-region (403) requests, and serves same-region authenticated requests with zero quota debit", async () => {
    const runtime = createBffRuntime({ deployRegion: "Global-Region" });

    const unauthRes = await runtime.app.request("http://127.0.0.1/v2/onboarding/samples");
    expect(unauthRes.status).toBe(401);

    const cnToken = await signTestAuthToken({
      userId: "usr_onboard_cn",
      homeRegion: "CN-Region",
      subscriptionTier: "FREE",
    });
    const crossRegionRes = await runtime.app.request("http://127.0.0.1/v2/onboarding/samples", {
      headers: {
        Authorization: `Bearer ${cnToken}`,
        "X-Region-Code": "CN-Region",
      },
    });
    expect(crossRegionRes.status).toBe(403);

    const globalToken = await signTestAuthToken({
      userId: "usr_onboard_global",
      homeRegion: "Global-Region",
      subscriptionTier: "FREE",
    });
    const headerMismatchRes = await runtime.app.request("http://127.0.0.1/v2/onboarding/samples", {
      headers: {
        Authorization: `Bearer ${globalToken}`,
        "X-Region-Code": "CN-Region",
      },
    });
    expect(headerMismatchRes.status).toBe(403);

    const okRes = await runtime.app.request("http://127.0.0.1/v2/onboarding/samples", {
      headers: {
        Authorization: `Bearer ${globalToken}`,
        "X-Region-Code": "Global-Region",
      },
    });
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as {
      samples: Array<{ post_id: string; title: string; manifest_url: string }>;
    };
    expect(okJson.samples.length).toBeGreaterThan(0);

    const ledgerSnap = await runtime.ports.quotaLedger.inspectAccountForTest("usr_onboard_global");
    expect(ledgerSnap.dailyCallsUsed).toBe(0);
  });
});
