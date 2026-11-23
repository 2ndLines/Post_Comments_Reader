import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { computePayloadHmacHex } from "../src/adapters/local/auth-hmac";
import { synthesizeDeterministicPcmWav } from "../src/domain/audio-format";
import { sha256HexSync } from "../src/domain/sha256";
import { createBffRuntime } from "../src/index";

async function signBffRequest(params: {
  readonly method: string;
  readonly path: string;
  readonly regionCode: "CN-Region" | "Global-Region";
  readonly bodyText: string;
  readonly accessToken: string;
  readonly hmacSigningKey: string;
  readonly tag: string;
}): Promise<Record<string, string>> {
  const timestampSec = Math.floor(Date.now() / 1000);
  const nonce = `nonce_m23_${params.tag}_${Math.random().toString(16).slice(2, 10)}`;
  const hmacHex = await computePayloadHmacHex({
    method: params.method,
    path: params.path,
    regionCode: params.regionCode,
    timestampSec,
    nonce,
    rawBodyText: params.bodyText,
    secret: params.hmacSigningKey,
  });
  return {
    "Content-Type": "application/json",
    Authorization: `Bearer ${params.accessToken}`,
    "X-Trace-ID": `trc_m23_${params.tag}`,
    "X-Region-Code": params.regionCode,
    "X-Timestamp": String(timestampSec),
    "X-Nonce": nonce,
    "X-Device-Attest": "attest_workbench_v3_m23",
    "X-Payload-HMAC": hmacHex,
  };
}

function handleMockLinkedKeyRequest(rawBodyText: string): Response {
  const body = JSON.parse(rawBodyText) as {
    llm_vendor_id: string;
    expected_region: string;
  };
  if (body.llm_vendor_id === "llm_cn_ds" && body.expected_region !== "CN-Region") {
    return new Response(JSON.stringify({ error_code: "REGION_ISOLATION_MISMATCH" }), {
      status: 403,
    });
  }
  if (body.llm_vendor_id === "llm_cn_ds") {
    return new Response(
      JSON.stringify({
        ok: true,
        api_key: "sk_linked_secret_cn_9999",
        base_url: "https://api.deepseek.com",
      }),
      { status: 200 },
    );
  }
  return new Response("not found", { status: 404 });
}

function createMockCloudAndOrchestratorFetch(state: { ttsCalls: number }): typeof fetch {
  return async (input, init) => {
    const url = typeof input === "string" ? input : input.toString();
    if (url.endsWith("/internal/v2/vendors/resolve-linked-key")) {
      return handleMockLinkedKeyRequest(String(init?.body ?? "{}"));
    }

    if (url.includes("/v1/tools/tts")) {
      state.ttsCalls += 1;
      await new Promise<void>((resolve) => setTimeout(resolve, 45));
      const wav = synthesizeDeterministicPcmWav({
        seedText: String(init?.body ?? "tts"),
        durationMs: 1500,
      });
      return new Response(new Uint8Array(wav).buffer, { status: 200 });
    }

    if (url.includes("/audio/speech")) {
      state.ttsCalls += 1;
      const mp3Bytes = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x11, 0x22, 0x33]);
      return new Response(mp3Bytes.buffer, { status: 200 });
    }

    return new Response("upstream error", { status: 500 });
  };
}

describe("M-BFF-02 & M-BFF-03: Disk PUBLIC Singleflight Cache, PRIVATE Isolation, TTS Vendors & Metering", () => {
  it("coalesces concurrent PUBLIC synthesis via Singleflight (1 TTS call), persists across restart, and isolates PRIVATE slices", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_m_bff_02_"));
    const upstreamState = { ttsCalls: 0 };
    const mockFetch = createMockCloudAndOrchestratorFetch(upstreamState);

    try {
      const runtime1 = createBffRuntime({
        dataDir: tempDir,
        dynamicRegionRouting: true,
        orchestratorUrl: "http://orchestrator.mock",
        fetchImpl: mockFetch,
      });

      // Register CN-Region user A and CN-Region user B
      const regARes = await runtime1.app.request("http://localhost/v2/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "alice_cn@example.com",
          username: "Alice CN",
          home_region: "CN-Region",
          subscription_tier: "PRO",
        }),
      });
      const alice = (await regARes.json()) as {
        user: { account_id: string };
        session: { access_token: string; hmac_signing_key: string };
      };

      const regBRes = await runtime1.app.request("http://localhost/v2/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "bob_cn@example.com",
          username: "Bob CN",
          home_region: "CN-Region",
          subscription_tier: "PRO",
        }),
      });
      const bob = (await regBRes.json()) as {
        session: { access_token: string; hmac_signing_key: string };
      };

      // Reject missing billing with 422 and reject cross-region linked LLM key with 403
      const missingBillingRes = await runtime1.app.request("http://localhost/v2/ops/vendors/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          display_name: "No Billing TTS",
          region: "CN-Region",
          protocol: "deepseek_tts",
          base_url: "https://api.deepseek.com",
          api_key: "sk_123456",
          model_id: "deepseek-tts-v1",
        }),
      });
      expect(missingBillingRes.status).toBe(422);

      const crossRegionLinkRes = await runtime1.app.request("http://localhost/v2/ops/vendors/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          display_name: "Cross Region Linked TTS",
          region: "Global-Region",
          protocol: "deepseek_tts",
          model_id: "deepseek-tts-v1",
          linked_llm_vendor_id: "llm_cn_ds",
          billing: { currency: "CNY", billing_mode: "PER_10K_CHARS", price_rate: 1.2 },
        }),
      });
      expect(crossRegionLinkRes.status).toBe(403);

      // Save valid same-region linked LLM-TTS vendor & check 0600 file mode
      const saveVendorRes = await runtime1.app.request("http://localhost/v2/ops/vendors/tts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "tts_ds_cn_linked",
          preset_vendor_key: "deepseek_tts",
          vendor_category: "LLM_TTS",
          display_name: "DeepSeek Linked CN",
          region: "CN-Region",
          protocol: "deepseek_tts",
          model_id: "deepseek-tts-v1",
          linked_llm_vendor_id: "llm_cn_ds",
          billing: { currency: "CNY", billing_mode: "PER_10K_CHARS", price_rate: 10.0 },
          voice_map: { HOST_PRIMARY: "stella" },
        }),
      });
      expect(saveVendorRes.status).toBe(200);
      const ttsJsonMode = fs.statSync(path.join(tempDir, "tts_vendors.json")).mode & 0o777;
      expect(ttsJsonMode).toBe(0o600);

      // Fire 5 CONCURRENT PUBLIC synthesize-script requests for identical line -> Singleflight coalescing!
      const scriptPayload = JSON.stringify({
        post_id: "post_sf_01",
        source_domain: "www.reddit.com",
        client_cache_domain: "PUBLIC",
        target_lang: "zh-CN",
        tts_mode: "vendor",
        vendor_id: "tts_ds_cn_linked",
        lines: [
          {
            line_seq: 1,
            utterance_id: "utt_sf_1",
            chapter_title: "公开并发防击穿章节",
            utterance_kind: "SAME_LANG_VERBATIM",
            unit_id: "u_sf_1",
            voice_slot: "HOST_PRIMARY",
            emotion: "NEUTRAL",
            pause_before_ms: 200,
            display_text: "这是一段用于测试五个并发请求只触发一次上游合成的公开评论原文。",
            source_clean_text: "这是一段用于测试五个并发请求只触发一次上游合成的公开评论原文。",
          },
        ],
      });

      const concurrentResponses = await Promise.all(
        [1, 2, 3, 4, 5].map(async (idx) => {
          const headers = await signBffRequest({
            method: "POST",
            path: "/v2/ops/tts/synthesize-script",
            regionCode: "CN-Region",
            bodyText: scriptPayload,
            accessToken: alice.session.access_token,
            hmacSigningKey: alice.session.hmac_signing_key,
            tag: `sf_${idx}`,
          });
          const res = await runtime1.app.request("http://localhost/v2/ops/tts/synthesize-script", {
            method: "POST",
            headers,
            body: scriptPayload,
          });
          expect(res.status).toBe(200);
          return (await res.json()) as {
            slices: Array<{
              voice_used: string;
              provider_used: string;
              cache_hit: boolean;
              cost_cny: number;
              saved_cost_cny: number;
              audio_url: string;
              audio_sha256: string;
            }>;
          };
        }),
      );

      expect(upstreamState.ttsCalls).toBe(1);
      const hitSlices = concurrentResponses.filter((r) => r.slices[0]?.cache_hit === true);
      const missSlices = concurrentResponses.filter((r) => r.slices[0]?.cache_hit === false);
      expect(missSlices.length).toBe(1);
      expect(hitSlices.length).toBe(4);
      expect(missSlices[0]?.slices[0]?.voice_used).toBe("stella");
      expect(hitSlices.every((r) => r.slices[0]?.voice_used === "stella")).toBe(true);
      expect(hitSlices.every((r) => r.slices[0]?.cost_cny === 0)).toBe(true);
      expect(hitSlices.every((r) => (r.slices[0]?.saved_cost_cny ?? 0) > 0)).toBe(true);

      const rawCacheIndex = fs.readFileSync(
        path.join(tempDir, "public-audio-cache", "index.json"),
        "utf8",
      );
      expect(rawCacheIndex).toContain('"voice_used": "stella"');
      expect(rawCacheIndex).toContain('"provider_used": "tts_ds_cn_linked"');

      // Serve public audio slice with sniffed audio/wav MIME & X-Audio-SHA256
      const pubAudioUrl = concurrentResponses[0]?.slices[0]?.audio_url ?? "";
      const pubSliceRes = await runtime1.app.request(`http://localhost${pubAudioUrl}`);
      expect(pubSliceRes.status).toBe(200);
      expect(pubSliceRes.headers.get("Content-Type")).toBe("audio/wav");
      expect(pubSliceRes.headers.get("X-Audio-SHA256")).toBe(
        concurrentResponses[0]?.slices[0]?.audio_sha256,
      );

      // Re-instantiate runtime2 on same dataDir (process restart simulation): 0 new TTS calls!
      const runtime2 = createBffRuntime({
        dataDir: tempDir,
        dynamicRegionRouting: true,
        orchestratorUrl: "http://orchestrator.mock",
        fetchImpl: mockFetch,
      });
      const restartHeaders = await signBffRequest({
        method: "POST",
        path: "/v2/ops/tts/synthesize-script",
        regionCode: "CN-Region",
        bodyText: scriptPayload,
        accessToken: alice.session.access_token,
        hmacSigningKey: alice.session.hmac_signing_key,
        tag: "after_restart",
      });
      const restartSynthRes = await runtime2.app.request(
        "http://localhost/v2/ops/tts/synthesize-script",
        { method: "POST", headers: restartHeaders, body: scriptPayload },
      );
      expect(restartSynthRes.status).toBe(200);
      const restartJson = (await restartSynthRes.json()) as {
        slices: Array<{ voice_used: string; cache_hit: boolean; cost_cny: number }>;
      };
      expect(upstreamState.ttsCalls).toBe(1);
      expect(restartJson.slices[0]?.cache_hit).toBe(true);
      expect(restartJson.slices[0]?.voice_used).toBe("stella");
      expect(restartJson.slices[0]?.cost_cny).toBe(0);

      // PRIVATE slice isolation: non-whitelist domain forces PRIVATE and blocks Bob with 403 PRIVATE_CACHE_FORBIDDEN
      const privPayload = JSON.stringify({
        post_id: "post_priv_01",
        source_domain: "www.zhihu.com",
        client_cache_domain: "PUBLIC",
        target_lang: "zh-CN",
        tts_mode: "vendor",
        vendor_id: "tts_ds_cn_linked",
        lines: [
          {
            line_seq: 1,
            utterance_id: "utt_priv_1",
            utterance_kind: "HOST_TRANSITION",
            voice_slot: "HOST_PRIMARY",
            emotion: "NEUTRAL",
            pause_before_ms: 200,
            display_text: "非公开白名单来源强制转入内存加密隔离区。",
          },
        ],
      });
      const privHeaders = await signBffRequest({
        method: "POST",
        path: "/v2/ops/tts/synthesize-script",
        regionCode: "CN-Region",
        bodyText: privPayload,
        accessToken: alice.session.access_token,
        hmacSigningKey: alice.session.hmac_signing_key,
        tag: "priv_synth",
      });
      const privSynthRes = await runtime2.app.request(
        "http://localhost/v2/ops/tts/synthesize-script",
        { method: "POST", headers: privHeaders, body: privPayload },
      );
      expect(privSynthRes.status).toBe(200);
      const privSynthJson = (await privSynthRes.json()) as {
        effective_cache_domain: string;
        slices: Array<{ audio_url: string; cache_hit: boolean }>;
      };
      expect(privSynthJson.effective_cache_domain).toBe("PRIVATE");
      expect(privSynthJson.slices[0]?.cache_hit).toBe(false);

      const privAudioPath = privSynthJson.slices[0]?.audio_url ?? "";
      const aliceFetchPriv = await runtime2.app.request(`http://localhost${privAudioPath}`, {
        headers: { Authorization: `Bearer ${alice.session.access_token}` },
      });
      expect(aliceFetchPriv.status).toBe(200);
      expect(aliceFetchPriv.headers.get("Content-Type")).toBe("audio/wav");

      const bobFetchPriv = await runtime2.app.request(`http://localhost${privAudioPath}`, {
        headers: { Authorization: `Bearer ${bob.session.access_token}` },
      });
      expect(bobFetchPriv.status).toBe(403);
      const bobErr = (await bobFetchPriv.json()) as { error_code: string };
      expect(bobErr.error_code).toBe("PRIVATE_CACHE_FORBIDDEN");
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  it("handles catalog, draft MP3 audition, verbatim guard, mid-script quota handover, routing simulation, and cache clear", async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "pcr_m_bff_03_"));
    const upstreamState = { ttsCalls: 0 };
    const mockFetch = createMockCloudAndOrchestratorFetch(upstreamState);

    try {
      const runtime = createBffRuntime({
        dataDir: tempDir,
        dynamicRegionRouting: true,
        orchestratorUrl: "http://orchestrator.mock",
        fetchImpl: mockFetch,
      });

      // Catalog lists NEURAL_TTS, LLM_TTS, custom, and macos_native
      const catRes = await runtime.app.request("http://localhost/v2/ops/catalog/tts-vendors");
      expect(catRes.status).toBe(200);
      const catJson = (await catRes.json()) as {
        presets: Array<{ vendor_category: string }>;
        macos_native: { available: boolean };
      };
      expect(catJson.presets.some((p) => p.vendor_category === "NEURAL_TTS")).toBe(true);
      expect(catJson.presets.some((p) => p.vendor_category === "LLM_TTS")).toBe(true);
      expect(catJson.presets.some((p) => p.vendor_category === "custom")).toBe(true);
      expect(typeof catJson.macos_native.available).toBe("boolean");

      // Draft MP3 audition caches on PUBLIC and sniffs audio/mpeg
      const audBody = JSON.stringify({
        mode: "draft",
        cache_domain: "PUBLIC",
        text: "Draft MP3 voice audition test.",
        draft_vendor: {
          region: "Global-Region",
          protocol: "openai_speech",
          base_url: "https://api.openai.com/v1",
          api_key: "sk_test_mp3",
          model_id: "gpt-4o-mini-tts",
          billing: { currency: "USD", billing_mode: "PER_MINUTE_AUDIO", price_rate: 0.015 },
        },
      });
      const aud1 = await runtime.app.request("http://localhost/v2/ops/vendors/tts/audition", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: audBody,
      });
      expect(aud1.status).toBe(200);
      const aud1Json = (await aud1.json()) as {
        voice_used: string;
        cache_hit: boolean;
        mime_type: string;
        audio_url: string;
      };
      expect(aud1Json.cache_hit).toBe(false);
      expect(aud1Json.voice_used).toBe("alloy");
      expect(aud1Json.mime_type).toBe("audio/mpeg");

      const aud2 = await runtime.app.request("http://localhost/v2/ops/vendors/tts/audition", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: audBody,
      });
      const aud2Json = (await aud2.json()) as {
        voice_used: string;
        cache_hit: boolean;
        cost_cny: number;
      };
      expect(aud2Json.cache_hit).toBe(true);
      expect(aud2Json.voice_used).toBe("alloy");
      expect(aud2Json.cost_cny).toBe(0);

      const mp3Stream = await runtime.app.request(`http://localhost${aud1Json.audio_url}`);
      expect(mp3Stream.headers.get("Content-Type")).toBe("audio/mpeg");

      // Set Test Bench quota to 2000 ms to trigger mid-script handover after line 2 (1500ms each)
      await runtime.app.request("http://localhost/v2/ops/users/usr_test_bench", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ set_remaining_quota_ms: 2000 }),
      });
      const usersRes = await runtime.app.request("http://localhost/v2/ops/users");
      const usersJson = (await usersRes.json()) as {
        users: Array<{
          account_id: string;
          session: { access_token: string; hmac_signing_key: string };
        }>;
      };
      const bench = usersJson.users.find((u) => u.account_id === "usr_test_bench");
      if (!bench) {
        throw new Error("Expected usr_test_bench");
      }

      // Reject tampered SAME_LANG_VERBATIM text with 422
      const tamperedPayload = JSON.stringify({
        post_id: "post_tamper_1",
        source_domain: "www.reddit.com",
        client_cache_domain: "PUBLIC",
        target_lang: "zh-CN",
        tts_mode: "auto_route",
        lines: [
          {
            line_seq: 1,
            utterance_id: "utt_t1",
            utterance_kind: "SAME_LANG_VERBATIM",
            unit_id: "u_t1",
            voice_slot: "OP_DEDICATED",
            emotion: "NEUTRAL",
            pause_before_ms: 200,
            display_text: "被篡改后的同语种文本",
            source_clean_text: "原始不可修改的同语种文本",
          },
        ],
      });
      const tamperHeaders = await signBffRequest({
        method: "POST",
        path: "/v2/ops/tts/synthesize-script",
        regionCode: "Global-Region",
        bodyText: tamperedPayload,
        accessToken: bench.session.access_token,
        hmacSigningKey: bench.session.hmac_signing_key,
        tag: "tamper_1",
      });
      const tamperRes = await runtime.app.request("http://localhost/v2/ops/tts/synthesize-script", {
        method: "POST",
        headers: tamperHeaders,
        body: tamperedPayload,
      });
      expect(tamperRes.status).toBe(422);

      // Mid-script handover on 3-line script with 2000ms quota
      const threeLinePayload = JSON.stringify({
        post_id: "post_handover_1",
        source_domain: "www.reddit.com",
        client_cache_domain: "PUBLIC",
        target_lang: "zh-CN",
        tts_mode: "auto_route",
        lines: [
          {
            line_seq: 1,
            utterance_id: "utt_h1",
            utterance_kind: "HOST_TRANSITION",
            voice_slot: "HOST_PRIMARY",
            emotion: "NEUTRAL",
            pause_before_ms: 200,
            display_text: "第一句串场导语。",
          },
          {
            line_seq: 2,
            utterance_id: "utt_h2",
            utterance_kind: "SAME_LANG_VERBATIM",
            unit_id: "u_h2",
            voice_slot: "OP_DEDICATED",
            emotion: "NEUTRAL",
            pause_before_ms: 200,
            display_text: "第二句原帖核心结论内容，消耗完剩余配额。",
          },
          {
            line_seq: 3,
            utterance_id: "utt_h3",
            utterance_kind: "SAME_LANG_VERBATIM",
            unit_id: "u_h3",
            voice_slot: "NETIZEN_SLOT_0",
            emotion: "NEUTRAL",
            pause_before_ms: 200,
            display_text: "第三句评论应在配额归零后移交客户端离线朗读。",
            text_sha256: sha256HexSync(
              "u_h3||author||第三句评论应在配额归零后移交客户端离线朗读。",
            ),
          },
        ],
      });
      const handoverHeaders = await signBffRequest({
        method: "POST",
        path: "/v2/ops/tts/synthesize-script",
        regionCode: "Global-Region",
        bodyText: threeLinePayload,
        accessToken: bench.session.access_token,
        hmacSigningKey: bench.session.hmac_signing_key,
        tag: "handover_1",
      });
      const handoverRes = await runtime.app.request(
        "http://localhost/v2/ops/tts/synthesize-script",
        { method: "POST", headers: handoverHeaders, body: threeLinePayload },
      );
      expect(handoverRes.status).toBe(200);
      const handoverJson = (await handoverRes.json()) as {
        slices: unknown[];
        handover: {
          completed_utterance_seq: number;
          remaining_quota_ms: number;
          handover_units: Array<{ unit_id: string }>;
        } | null;
        billing_summary: { remaining_quota_ms: number };
      };
      expect(handoverJson.slices.length).toBe(2);
      expect(handoverJson.handover?.completed_utterance_seq).toBe(2);
      expect(handoverJson.handover?.remaining_quota_ms).toBe(0);
      expect(handoverJson.handover?.handover_units[0]?.unit_id).toBe("u_h3");
      expect(handoverJson.billing_summary.remaining_quota_ms).toBe(0);

      // Next request with 0ms quota returns 402 QUOTA_EXHAUSTED
      const zeroQuotaHeaders = await signBffRequest({
        method: "POST",
        path: "/v2/ops/tts/synthesize-script",
        regionCode: "Global-Region",
        bodyText: threeLinePayload,
        accessToken: bench.session.access_token,
        hmacSigningKey: bench.session.hmac_signing_key,
        tag: "zero_quota_402",
      });
      const zeroQuotaRes = await runtime.app.request(
        "http://localhost/v2/ops/tts/synthesize-script",
        { method: "POST", headers: zeroQuotaHeaders, body: threeLinePayload },
      );
      expect(zeroQuotaRes.status).toBe(402);

      // Routing config PUT/GET + simulate + DELETE /v2/ops/cache/public
      const putCfgRes = await runtime.app.request("http://localhost/v2/ops/routing/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          t_hedge_ms: 500,
          usd_to_cny_rate: 7.3,
          max_run_budget_cny: 8.0,
          free_tier_prefer_macos_offline: true,
          public_domain_whitelist: ["www.reddit.com", "news.ycombinator.com"],
        }),
      });
      expect(putCfgRes.status).toBe(200);

      const simRes = await runtime.app.request("http://localhost/v2/ops/routing/simulate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          region_code: "Global-Region",
          subscription_tier: "PRO",
          char_count: 2400,
          slice_count: 12,
          expected_cache_hit_rate_pct: 60,
        }),
      });
      expect(simRes.status).toBe(200);
      const simJson = (await simRes.json()) as {
        usd_to_cny_rate: number;
        candidates: unknown[];
      };
      expect(simJson.usd_to_cny_rate).toBe(7.3);
      expect(simJson.candidates.length).toBeGreaterThan(0);

      const clearRes = await runtime.app.request("http://localhost/v2/ops/cache/public", {
        method: "DELETE",
      });
      expect(clearRes.status).toBe(200);
      const clearJson = (await clearRes.json()) as {
        cleared: boolean;
        public_cache_stats: { entry_count: number };
      };
      expect(clearJson.cleared).toBe(true);
      expect(clearJson.public_cache_stats.entry_count).toBe(0);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});
