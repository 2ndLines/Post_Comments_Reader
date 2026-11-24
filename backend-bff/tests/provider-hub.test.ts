import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { describe, expect, it } from "vitest";
import { PersistentProviderHubStore } from "../src/adapters/local/persistent-provider-hub";
import { PersistentTtsVendorStore } from "../src/adapters/local/persistent-tts-store";
import { registerProviderHubOpsRoutes } from "../src/adapters/local/provider-hub-ops";
import type { ScriptSynthesisService } from "../src/adapters/local/script-synthesis";

function withTempDir<T>(fn: (dir: string) => T | Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "pcr-provider-hub-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => {
      rmSync(dir, { recursive: true, force: true });
    });
}

function createMockOrchestratorFetch(
  calls: Array<{ url: string; method: string; body: string }>,
): typeof fetch {
  return async (input, init) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ url, method, body });

    if (url.endsWith("/internal/v2/vendors/llm/models")) {
      return Response.json({
        ok: true,
        latency_ms: 42,
        protocol: "openai_compatible",
        models: [
          { model_id: "qwen-max-latest", display_name: "Qwen Max Latest", owned_by: "qwen" },
          { model_id: "qwen3-tts-flash", display_name: "Qwen3 TTS Flash", owned_by: "qwen" },
        ],
        error: "",
        error_detail: "",
      });
    }
    if (url.endsWith("/internal/v2/vendors/llm/sync-provider")) {
      return Response.json({ updated_count: 1 });
    }
    if (url.includes("/internal/v2/vendors/llm/by-provider/")) {
      return Response.json({ deleted_count: 1 });
    }
    return new Response("not found", { status: 404 });
  };
}

const SAMPLE_QWEN_TTS_HTML = `<table>
<tr><td>Bellona</td><td>描述 :声音洪亮（女性）</td><td>中文、英语</td><td>千问3-TTS-Flash:qwen3-tts-flash</td></tr>
<tr><td>Arthur</td><td>描述 :质朴嗓音（男性）</td><td>中文、英语</td><td>千问3-TTS-Flash-Realtime:qwen3-tts-flash-realtime</td></tr>
</table>`;

const SAMPLE_QWEN_AUDIO_HTML = `<h3>qwen-audio-3.1-tts-flash</h3>
<table><tr><td>名称 : 于小云 voice 参数 : yuxiaoyun_v3.1</td><td>女</td><td>元气</td></tr></table>`;

function createVoiceDiscoveryMockFetch(): typeof fetch {
  return async (input, init) => {
    const url = String(input);
    if (url.includes("api.elevenlabs.io/v2/voices")) {
      const headers = new Headers(init?.headers);
      expect(headers.get("xi-api-key")).toBe("sk-el-key-1234");
      return Response.json({
        voices: [
          {
            voice_id: "el_voice_01",
            name: "Rachel",
            labels: { gender: "female", accent: "american", language: "en-US" },
          },
        ],
      });
    }
    if (url.endsWith("/v1/get_voice")) {
      return Response.json({
        base_resp: { status_code: 0, status_msg: "success" },
        system_voice: [{ voice_id: "mm_sys_1", voice_name: "播客女声" }],
        voice_cloning: [{ voice_id: "mm_clone_1", voice_name: "自建主播" }],
      });
    }
    if (url.includes("/voice-list/qwen-audio-tts")) {
      return new Response(SAMPLE_QWEN_AUDIO_HTML, { status: 200 });
    }
    if (url.includes("/voice-list/qwen-tts")) {
      return new Response(SAMPLE_QWEN_TTS_HTML, { status: 200 });
    }
    if (url.includes("/api/v1/services/audio/tts/customization")) {
      return Response.json({
        output: {
          voice_list: [{ voice: "qwen_clone_host_01", target_model: "qwen3-tts-flash" }],
        },
      });
    }
    return new Response("not found", { status: 404 });
  };
}

describe("Unified Provider Hub & Model Metadata Registry", () => {
  it("persists providers and model metadata across restarts and masks secrets", async () => {
    await withTempDir((dir) => {
      const store1 = new PersistentProviderHubStore(dir);
      const builtin = store1.getMergedModelsMetadata();
      const qwenFlash = builtin.find(
        (m) => m.vendor_key === "qwen" && m.model_id === "qwen3-tts-flash",
      );
      const qwenPlus = builtin.find(
        (m) => m.vendor_key === "qwen" && m.model_id === "qwen-audio-3.1-tts-plus",
      );
      const qwenAudioFlash = builtin.find(
        (m) => m.vendor_key === "qwen" && m.model_id === "qwen-audio-3.1-tts-flash",
      );
      expect(qwenFlash?.protocol).toBe("dashscope_http_tts");
      expect(qwenFlash?.voices.some((v) => v.voice_id === "Cherry")).toBe(true);
      expect(qwenPlus?.protocol).toBe("dashscope_http_tts");
      expect(qwenPlus?.base_url).toBe(
        "https://maas.qianwenaiapi.com/api/v1/services/audio/tts/SpeechSynthesizer",
      );
      expect(qwenPlus?.voices.some((v) => v.voice_id === "longanhuan_v3.1")).toBe(true);
      expect(qwenAudioFlash?.tts_billing?.billing_mode).toBe("PER_1M_TOKENS");

      const saved = store1.upsertProvider({
        vendor_key: "qwen",
        display_name: "千问主账号",
        region: "CN-Region",
        api_key: "sk-qwen-secret-9988",
        default_llm_base_url: "https://maas.qianwenaiapi.com/compatible-mode/v1",
        default_tts_base_url:
          "https://cn-beijing.maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation",
      });
      expect(saved.has_api_key).toBe(true);
      expect(saved.masked_key_preview).toBe("***9988");
      expect(JSON.stringify(saved)).not.toContain("sk-qwen-secret-9988");

      store1.upsertModelMetadata({
        vendor_key: "qwen",
        model_id: "qwen3-tts-custom",
        label: "Qwen3 TTS Custom",
        capability: "tts",
        tts_category: "LLM_TTS",
        protocol: "dashscope_http_tts",
        base_url: "https://custom.qianwen.example/tts",
        supported_languages: ["zh-CN", "en-US", "ja-JP"],
        voices: [{ voice_id: "MyVoice", label: "自定义主播" }],
        default_voice_map: { HOST_PRIMARY: "MyVoice" },
        tts_billing: { currency: "CNY", billing_mode: "PER_10K_CHARS", price_rate: 0.9 },
        source: "custom",
      });

      const store2 = new PersistentProviderHubStore(dir);
      expect(store2.listProvidersPublic().length).toBe(1);
      expect(store2.getProviderRecord(saved.id)?.api_key).toBe("sk-qwen-secret-9988");
      const recoveredMeta = store2
        .getMergedModelsMetadata()
        .find((m) => m.vendor_key === "qwen" && m.model_id === "qwen3-tts-custom");
      expect(recoveredMeta?.base_url).toBe("https://custom.qianwen.example/tts");
      expect(recoveredMeta?.supported_languages).toEqual(["zh-CN", "en-US", "ja-JP"]);
      expect(recoveredMeta?.voices[0]?.voice_id).toBe("MyVoice");
    });
  });

  it("supports provider creation, model discovery, TTS attachment without re-entering API key, credential sync, and cascade delete", async () => {
    await withTempDir(async (dir) => {
      const providerHubStore = new PersistentProviderHubStore(dir);
      const orchestratorCalls: Array<{ url: string; method: string; body: string }> = [];
      const mockFetch = createMockOrchestratorFetch(orchestratorCalls);
      const ttsVendorStore = new PersistentTtsVendorStore(dir, "http://127.0.0.1:8788", mockFetch);

      const app = new Hono();
      registerProviderHubOpsRoutes(app, {
        providerHubStore,
        ttsVendorStore,
        scriptSynthesis: {} as ScriptSynthesisService,
        orchestratorUrl: "http://127.0.0.1:8788",
        fetchImpl: mockFetch,
      });

      const createResp = await app.request("/v2/ops/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vendor_key: "qwen",
          display_name: "阿里云千问",
          region: "CN-Region",
          api_key: "sk-qwen-first-key-1111",
          default_llm_base_url: "https://maas.qianwenaiapi.com/compatible-mode/v1",
        }),
      });
      expect(createResp.status).toBe(200);
      const createdJson = (await createResp.json()) as {
        provider: { id: string; masked_key_preview: string };
      };
      const providerId = createdJson.provider.id;
      expect(createdJson.provider.masked_key_preview).toBe("***1111");

      const discoverResp = await app.request(`/v2/ops/providers/${providerId}/models/discover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      expect(discoverResp.status).toBe(200);
      const discoverJson = (await discoverResp.json()) as {
        ok: boolean;
        discovered_count: number;
        stored_models: Array<{ model_id: string; capability: string }>;
      };
      expect(discoverJson.ok).toBe(true);
      expect(discoverJson.discovered_count).toBe(2);
      expect(
        discoverJson.stored_models.some(
          (m) => m.model_id === "qwen-max-latest" && m.capability === "llm",
        ),
      ).toBe(true);

      const attachTtsResp = await app.request(`/v2/ops/providers/${providerId}/models/attach`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          capability: "tts",
          vendor_category: "LLM_TTS",
          display_name: "阿里云千问 · qwen3-tts-flash",
          protocol: "dashscope_http_tts",
          base_url:
            "https://cn-beijing.maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation",
          model_id: "qwen3-tts-flash",
          enabled: true,
          priority: 5,
          timeout_ms: 12000,
          billing: { currency: "CNY", billing_mode: "PER_10K_CHARS", price_rate: 0.8 },
          voice_map: { HOST_PRIMARY: "Cherry", OP_DEDICATED: "Ethan" },
          voices: [
            { voice_id: "Cherry", label: "Cherry (阳光女声)" },
            { voice_id: "Ethan", label: "Ethan (阳光男声)" },
          ],
          supported_languages: ["zh-CN", "en-US", "ja-JP"],
        }),
      });
      expect(attachTtsResp.status).toBe(200);
      const attachedJson = (await attachTtsResp.json()) as {
        vendor: { id: string; provider_id?: string; masked_key_preview: string };
      };
      expect(attachedJson.vendor.provider_id).toBe(providerId);
      expect(attachedJson.vendor.masked_key_preview).toBe("***1111");

      const rotateResp = await app.request("/v2/ops/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: providerId,
          vendor_key: "qwen",
          display_name: "阿里云千问",
          region: "CN-Region",
          api_key: "sk-qwen-rotated-2222",
        }),
      });
      expect(rotateResp.status).toBe(200);
      expect(ttsVendorStore.listPublicViews()[0]?.masked_key_preview).toBe("***2222");
      expect(
        orchestratorCalls.some((c) => c.url.endsWith("/internal/v2/vendors/llm/sync-provider")),
      ).toBe(true);

      const delResp = await app.request(`/v2/ops/providers/${providerId}`, { method: "DELETE" });
      expect(delResp.status).toBe(200);
      expect(ttsVendorStore.listPublicViews().length).toBe(0);
      expect(
        orchestratorCalls.some((c) =>
          c.url.endsWith(`/internal/v2/vendors/llm/by-provider/${providerId}`),
        ),
      ).toBe(true);
    });
  });

  it("discovers system and custom voices via ElevenLabs, MiniMax, Qwen docs+customization, and static catalogs", async () => {
    await withTempDir(async (dir) => {
      const providerHubStore = new PersistentProviderHubStore(dir);
      const mockFetch = createVoiceDiscoveryMockFetch();

      const ttsVendorStore = new PersistentTtsVendorStore(dir, "http://127.0.0.1:8788", mockFetch);
      const app = new Hono();
      registerProviderHubOpsRoutes(app, {
        providerHubStore,
        ttsVendorStore,
        scriptSynthesis: {} as ScriptSynthesisService,
        orchestratorUrl: "http://127.0.0.1:8788",
        fetchImpl: mockFetch,
      });

      const elProv = providerHubStore.upsertProvider({
        vendor_key: "elevenlabs",
        display_name: "ElevenLabs",
        region: "Global-Region",
        api_key: "sk-el-key-1234",
      });
      const elResp = await app.request(`/v2/ops/providers/${elProv.id}/voices/discover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ protocol: "elevenlabs", model_id: "eleven_flash_v2_5" }),
      });
      const elJson = (await elResp.json()) as {
        ok: boolean;
        supported: boolean;
        discovered_count: number;
        voices: Array<{ voice_id: string }>;
      };
      expect(elJson.ok).toBe(true);
      expect(elJson.supported).toBe(true);
      expect(elJson.discovered_count).toBe(1);
      expect(elJson.voices.some((v) => v.voice_id === "el_voice_01")).toBe(true);

      const mmProv = providerHubStore.upsertProvider({
        vendor_key: "minimax",
        display_name: "MiniMax",
        region: "CN-Region",
        api_key: "sk-mm-key-5678",
      });
      const mmResp = await app.request(`/v2/ops/providers/${mmProv.id}/voices/discover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ protocol: "minimax_t2a", model_id: "speech-01-turbo" }),
      });
      const mmJson = (await mmResp.json()) as {
        ok: boolean;
        discovered_count: number;
        voices: Array<{ voice_id: string }>;
      };
      expect(mmJson.ok).toBe(true);
      expect(mmJson.discovered_count).toBe(2);
      expect(mmJson.voices.some((v) => v.voice_id === "mm_clone_1")).toBe(true);

      const qwenProv = providerHubStore.upsertProvider({
        vendor_key: "qwen",
        display_name: "千问",
        region: "CN-Region",
        api_key: "sk-qwen-key-9012",
      });
      const qwenResp = await app.request(`/v2/ops/providers/${qwenProv.id}/voices/discover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          protocol: "dashscope_http_tts",
          base_url:
            "https://cn-beijing.maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation",
          model_id: "qwen3-tts-flash",
        }),
      });
      const qwenJson = (await qwenResp.json()) as {
        ok: boolean;
        voices: Array<{ voice_id: string }>;
      };
      expect(qwenJson.ok).toBe(true);
      expect(qwenJson.voices.some((v) => v.voice_id === "Cherry")).toBe(true);
      expect(qwenJson.voices.some((v) => v.voice_id === "Bellona")).toBe(true);
      expect(qwenJson.voices.some((v) => v.voice_id === "Arthur")).toBe(false);
      expect(qwenJson.voices.some((v) => v.voice_id === "qwen_clone_host_01")).toBe(true);

      const qwenAudioResp = await app.request(`/v2/ops/providers/${qwenProv.id}/voices/discover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          protocol: "dashscope_http_tts",
          base_url: "https://maas.qianwenaiapi.com/api/v1/services/audio/tts/SpeechSynthesizer",
          model_id: "qwen-audio-3.1-tts-flash",
        }),
      });
      const qwenAudioJson = (await qwenAudioResp.json()) as {
        ok: boolean;
        voices: Array<{ voice_id: string }>;
      };
      expect(qwenAudioJson.ok).toBe(true);
      expect(qwenAudioJson.voices.some((v) => v.voice_id === "yuxiaoyun_v3.1")).toBe(true);

      const staticResp = await app.request(`/v2/ops/providers/${qwenProv.id}/voices/discover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ protocol: "openai_speech" }),
      });
      const staticJson = (await staticResp.json()) as {
        ok: boolean;
        supported: boolean;
        voices: Array<{ voice_id: string }>;
      };
      expect(staticJson.ok).toBe(true);
      expect(staticJson.supported).toBe(true);
      expect(staticJson.voices.some((v) => v.voice_id === "alloy")).toBe(true);
      expect(staticJson.voices.some((v) => v.voice_id === "coral")).toBe(true);

      const ssrfResp = await app.request(`/v2/ops/providers/${elProv.id}/voices/discover`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ protocol: "elevenlabs", base_url: "http://127.0.0.1:9999" }),
      });
      const ssrfJson = (await ssrfResp.json()) as { ok: boolean };
      expect(ssrfJson.ok).toBe(false);

      const attachResp = await app.request(`/v2/ops/providers/${qwenProv.id}/models/attach`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          capability: "tts",
          display_name: "千问 Flash 无手动角色映射",
          protocol: "dashscope_http_tts",
          base_url:
            "https://cn-beijing.maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation",
          model_id: "qwen3-tts-flash",
          enabled: true,
          priority: 10,
          timeout_ms: 12000,
          billing: { currency: "CNY", billing_mode: "PER_10K_CHARS", price_rate: 0.8 },
          voice_map: {},
          voices: [
            { voice_id: "Cherry", label: "Cherry" },
            { voice_id: "Ethan", label: "Ethan" },
          ],
        }),
      });
      expect(attachResp.status).toBe(200);
      const attached = (await attachResp.json()) as {
        vendor: { voice_map: Record<string, string> };
      };
      expect(attached.vendor.voice_map.HOST_PRIMARY).toBe("Cherry");
      expect(attached.vendor.voice_map.OP_DEDICATED).toBe("Ethan");
    });
  });

  it("filters non-text models during discovery, migrates stale Qwen TTS URLs on reload, and prioritizes native models", async () => {
    await withTempDir((dir) => {
      const store1 = new PersistentProviderHubStore(dir);
      const staleProv = store1.upsertProvider({
        vendor_key: "qwen",
        display_name: "千问旧配置",
        region: "CN-Region",
        api_key: "sk-qwen-old-1234",
        default_llm_base_url: "https://maas.qianwenaiapi.com/compatible-mode/v1",
        default_tts_base_url: "https://cn-beijing.maas.qianwenaiapi.com/api/v1",
      });
      store1.upsertModelMetadata({
        vendor_key: "qwen",
        model_id: "qwen-image-3.0-pro",
        capability: "llm",
        protocol: "openai_compatible",
        base_url: "https://maas.qianwenaiapi.com/compatible-mode/v1",
        source: "discovered",
      });
      store1.upsertModelMetadata({
        vendor_key: "qwen",
        model_id: "fun-asr-flash-2026-06-15",
        capability: "llm",
        protocol: "openai_compatible",
        base_url: "https://maas.qianwenaiapi.com/compatible-mode/v1",
        source: "discovered",
      });
      store1.upsertModelMetadata({
        vendor_key: "qwen",
        model_id: "qwen3.7-text-embedding",
        capability: "llm",
        protocol: "openai_compatible",
        base_url: "https://maas.qianwenaiapi.com/compatible-mode/v1",
        source: "discovered",
      });
      store1.upsertModelMetadata({
        vendor_key: "qwen",
        model_id: "antdigital/Ling-3.1-flash",
        capability: "llm",
        protocol: "openai_compatible",
        base_url: "https://maas.qianwenaiapi.com/compatible-mode/v1",
        source: "discovered",
      });
      store1.upsertModelMetadata({
        vendor_key: "qwen",
        model_id: "qwen3-tts-flash-realtime",
        capability: "tts",
        protocol: "dashscope_http_tts",
        base_url: "https://cn-beijing.maas.qianwenaiapi.com/api/v1",
        source: "discovered",
      });

      const store2 = new PersistentProviderHubStore(dir);
      const migratedProv = store2.getProviderRecord(staleProv.id);
      expect(migratedProv?.default_tts_base_url).toBe(
        "https://maas.qianwenaiapi.com/api/v1/services/audio/tts/SpeechSynthesizer",
      );

      const qwenLlms = store2
        .getMergedModelsMetadata()
        .filter((m) => m.vendor_key === "qwen" && m.capability === "llm");
      const llmIds = qwenLlms.map((m) => m.model_id);
      expect(llmIds.includes("qwen-image-3.0-pro")).toBe(false);
      expect(llmIds.includes("fun-asr-flash-2026-06-15")).toBe(false);
      expect(llmIds.includes("qwen3.7-text-embedding")).toBe(false);
      expect(llmIds.includes("antdigital/Ling-3.1-flash")).toBe(true);
      expect(llmIds[0]?.startsWith("qwen")).toBe(true);

      const migratedRealtime = store2
        .getMergedModelsMetadata()
        .find((m) => m.vendor_key === "qwen" && m.model_id === "qwen3-tts-flash-realtime");
      expect(migratedRealtime?.protocol).toBe("dashscope_ws_tts");
      expect(migratedRealtime?.base_url).toBe("wss://maas.qianwenaiapi.com/api-ws/v1/inference");
    });
  });

  it("supports ALL-Regions for CN-compliant vendors while blocking overseas vendors from CN/ALL", async () => {
    await withTempDir(async (dir) => {
      const app = new Hono();
      const providerHubStore = new PersistentProviderHubStore(dir);
      const mockFetch: typeof fetch = async () =>
        new Response(JSON.stringify({ ok: true }), { status: 200 });
      const ttsVendorStore = new PersistentTtsVendorStore(dir, "http://orch.mock", mockFetch);

      registerProviderHubOpsRoutes(app, {
        providerHubStore,
        ttsVendorStore,
        scriptSynthesis: {} as never,
        orchestratorUrl: "http://orch.mock",
        fetchImpl: mockFetch,
      });

      // 1. Overseas vendor (OpenAI) rejected for ALL-Regions and CN-Region
      const badOpenAi = await app.request("/v2/ops/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vendor_key: "openai",
          display_name: "OpenAI",
          region: "ALL-Regions",
          api_key: "sk-openai-test-9999",
          default_llm_base_url: "https://api.openai.com/v1",
        }),
      });
      expect(badOpenAi.status).toBe(400);
      const badOpenAiJson = (await badOpenAi.json()) as { error_code: string };
      expect(badOpenAiJson.error_code).toBe("INVALID_VENDOR_REGION");

      // 2. Overseas TTS vendor (ElevenLabs) rejected for ALL-Regions directly in TTS store
      const badTts = await ttsVendorStore.upsertVendor(
        {
          preset_vendor_key: "elevenlabs",
          display_name: "ElevenLabs Illegal ALL",
          region: "ALL-Regions",
          protocol: "elevenlabs",
          base_url: "https://api.elevenlabs.io",
          api_key: "sk-el-9999",
          model_id: "eleven_multilingual_v2",
          billing: { currency: "USD", billing_mode: "PER_10K_CHARS", price_rate: 1.5 },
        },
        "trc_bad_region",
      );
      expect(badTts.ok).toBe(false);
      if (!badTts.ok) {
        expect(badTts.error.error_code).toBe("INVALID_VENDOR_REGION");
      }

      // 3. CN-compliant vendor (Qwen) accepted for ALL-Regions and routed in BOTH CN and Global
      const okQwen = await app.request("/v2/ops/providers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          vendor_key: "qwen",
          display_name: "千问全球通用",
          region: "ALL-Regions",
          api_key: "sk-qwen-all-1234",
          default_llm_base_url: "https://maas.qianwenaiapi.com/compatible-mode/v1",
        }),
      });
      expect(okQwen.status).toBe(200);
      const okQwenBody = (await okQwen.json()) as { provider: { id: string; region: string } };
      expect(okQwenBody.provider.region).toBe("ALL-Regions");

      const attachRes = await app.request(
        `/v2/ops/providers/${encodeURIComponent(okQwenBody.provider.id)}/models/attach`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            capability: "tts",
            display_name: "Qwen3 TTS Flash ALL",
            protocol: "dashscope_http_tts",
            base_url:
              "https://maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation",
            model_id: "qwen3-tts-flash",
            enabled: true,
            priority: 1,
            timeout_ms: 12000,
            billing: { currency: "CNY", billing_mode: "PER_10K_CHARS", price_rate: 0.8 },
            voices: [{ voice_id: "Cherry", label: "Cherry" }],
          }),
        },
      );
      expect(attachRes.status).toBe(200);

      const cnVendors = await ttsVendorStore.buildRuntimeCloudVendors("CN-Region");
      const globalVendors = await ttsVendorStore.buildRuntimeCloudVendors("Global-Region");
      expect(cnVendors.some((v) => v.modelId === "qwen3-tts-flash")).toBe(true);
      expect(globalVendors.some((v) => v.modelId === "qwen3-tts-flash")).toBe(true);
    });
  });
});
