import { describe, expect, it } from "vitest";
import {
  type CloudTtsVendorConfig,
  HttpNeuralTtsAdapter,
  SessionTtsIntelligentRouter,
  type TtsWebSocketFactory,
  maskSecretPreview,
  redactTtsVendorConfig,
  resolveVendorVoiceId,
} from "../src/adapters/cloud/multi-vendor-tts";
import { MockTtsProvider } from "../src/adapters/local/mock-tts-provider";
import { InMemoryObservabilitySink } from "../src/adapters/local/observability";
import { TTS_VENDOR_CATALOG_PRESETS } from "../src/adapters/local/persistent-tts-store";
import { SessionVoiceAssigner } from "../src/domain/voice-assigner";

function buildMockVendors(): CloudTtsVendorConfig[] {
  return [
    {
      id: "openai-tts",
      displayName: "OpenAI Audio Speech",
      region: "Global-Region",
      protocol: "openai_speech",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "sk-global-openai-1234",
      modelId: "gpt-4o-mini-tts",
      enabled: true,
      priority: 1,
      voiceMap: {
        HOST: "alloy",
        OP_DEDICATED: "echo",
        "en-US:COMMENT_SLOT_0": "fable",
        COMMENT_SLOT_0: "onyx",
      },
      timeoutMs: 3000,
    },
    {
      id: "elevenlabs-tts",
      displayName: "ElevenLabs Flash v2.5",
      region: "Global-Region",
      protocol: "elevenlabs",
      baseUrl: "https://api.elevenlabs.io",
      apiKey: "el-global-9876",
      modelId: "eleven_flash_v2_5",
      enabled: true,
      priority: 2,
      voiceMap: {
        HOST: "voice_host_el",
        default: "voice_default_el",
      },
      timeoutMs: 3000,
    },
    {
      id: "volcengine-tts",
      displayName: "Volcengine Doubao TTS",
      region: "CN-Region",
      protocol: "volcengine_http",
      baseUrl: "https://openspeech.bytedance.com",
      apiKey: "volc-cn-4321",
      appId: "app_1001",
      modelId: "seed-tts-1.0",
      enabled: true,
      priority: 1,
      voiceMap: {
        HOST: "zh_male_rap",
        default: "BV001_streaming",
      },
      timeoutMs: 3000,
    },
    {
      id: "minimax-tts",
      displayName: "MiniMax T2A v2",
      region: "CN-Region",
      protocol: "minimax_t2a",
      baseUrl: "https://api.minimaxi.chat",
      apiKey: "mm-cn-5566",
      groupId: "grp_cn_99",
      modelId: "speech-02-turbo",
      enabled: true,
      priority: 2,
      voiceMap: {
        HOST: "female-shaonv",
        default: "male-qn-qingse",
      },
      timeoutMs: 3000,
    },
  ];
}

function createFakeWavBuffer(durationMs: number): ArrayBuffer {
  const sampleRate = 24_000;
  const bytesPerSample = 2;
  const byteRate = sampleRate * bytesPerSample;
  const dataSize = Math.round((durationMs / 1000) * byteRate);
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const encoder = new TextEncoder();
  const out = new Uint8Array(buffer);

  out.set(encoder.encode("RIFF"), 0);
  view.setUint32(4, 36 + dataSize, true);
  out.set(encoder.encode("WAVE"), 8);
  out.set(encoder.encode("fmt "), 12);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, bytesPerSample, true);
  view.setUint16(34, 16, true);
  out.set(encoder.encode("data"), 36);
  view.setUint32(40, dataSize, true);
  return buffer;
}

describe("SessionTtsIntelligentRouter & HttpNeuralTtsAdapter", () => {
  it("enforces strict regional isolation and never routes CN-Region traffic to Global-Region keys", () => {
    const onlyGlobalConfigured = buildMockVendors().map((v) =>
      v.region === "CN-Region" ? { ...v, apiKey: "" } : v,
    );
    const router = new SessionTtsIntelligentRouter(onlyGlobalConfigured);
    const fallback = new MockTtsProvider({ name: "local-cn-fallback" });

    const route = router.resolveRoute({
      deployRegion: "CN-Region",
      tier: "PRO",
      targetLang: "zh-CN",
      fallbackProvider: fallback,
    });

    expect(route.explanation.selectedProviderId).toBe("local-cn-fallback");
    expect(route.explanation.routeReason).toBe("no_cloud_key_deterministic_fallback");
    const globalAudits = route.explanation.candidatesConsidered.filter(
      (c) => c.region === "Global-Region",
    );
    expect(globalAudits.every((c) => !c.eligible && c.reason.startsWith("region_mismatch"))).toBe(
      true,
    );
  });

  it("prefers injected host OS adapter on FREE tier and selects same-region cloud pair on PRO tier", () => {
    const router = new SessionTtsIntelligentRouter(buildMockVendors());
    const osProvider = new MockTtsProvider({ name: "macos-native-say" });
    const fallback = new MockTtsProvider({ name: "local-fallback" });

    const freeRoute = router.resolveRoute({
      deployRegion: "CN-Region",
      tier: "FREE",
      targetLang: "zh-CN",
      overrideOsProvider: osProvider,
      fallbackProvider: fallback,
    });
    expect(freeRoute.primary.providerName).toBe("macos-native-say");
    expect(freeRoute.secondary.providerName).toBe("volcengine-tts");
    expect(freeRoute.explanation.routeReason).toBe("free_tier_host_os_preferred");

    const proRoute = router.resolveRoute({
      deployRegion: "CN-Region",
      tier: "PRO",
      targetLang: "zh-CN",
      overrideOsProvider: osProvider,
      fallbackProvider: fallback,
    });
    expect(proRoute.primary.providerName).toBe("volcengine-tts");
    expect(proRoute.secondary.providerName).toBe("minimax-tts");
    expect(proRoute.explanation.routeReason).toBe("multi_vendor_primary_with_same_region_failover");
  });

  it("hedges to secondary same-region cloud vendor when primary returns HTTP 500", async () => {
    const seenUrls: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      seenUrls.push(url);
      if (url.includes("openai.com")) {
        return new Response("upstream unavailable", { status: 503 });
      }
      return new Response(createFakeWavBuffer(1200), { status: 200 });
    };

    const router = new SessionTtsIntelligentRouter(buildMockVendors(), mockFetch);
    const obs = new InMemoryObservabilitySink();
    const { gateway } = router.createHedgedGateway(
      {
        deployRegion: "Global-Region",
        tier: "PRO",
        targetLang: "en-US",
        fallbackProvider: new MockTtsProvider({ name: "local-fallback" }),
      },
      {
        t_hedge_ms: 25,
        t_tts_timeout_ms: 500,
        failureThreshold: 3,
        cooldownMs: 30_000,
      },
      obs,
    );

    const outcome = await gateway.synthesize({
      ephemeralTaskId: "tsk_cloud_failover_1",
      text: "Here is a crisp production summary.",
      targetLang: "en-US",
      voiceSlot: "HOST",
      emotion: "NEUTRAL",
    });

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.value.route).toBe("SECONDARY_HEDGED");
      expect(outcome.value.chunk.durationMs).toBe(1200);
      expect(outcome.value.chunk.audioSha256).toMatch(/^[0-9a-f]{64}$/);
    }
    expect(seenUrls.some((u) => u.includes("api.openai.com/v1/audio/speech"))).toBe(true);
    expect(
      seenUrls.some((u) => u.includes("api.elevenlabs.io/v1/text-to-speech/voice_host_el")),
    ).toBe(true);
  });

  it("encodes and decodes Volcengine base64 JSON and MiniMax hex JSON protocols properly", async () => {
    const vendors = buildMockVendors();
    const volcVendor = vendors.find((v) => v.id === "volcengine-tts");
    const minimaxVendor = vendors.find((v) => v.id === "minimax-tts");
    if (!volcVendor || !minimaxVendor) {
      throw new Error("Expected mock CN vendors");
    }

    const fakeMp3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0x00, 0x00]);
    const b64Mp3 = btoa(String.fromCharCode(...fakeMp3));
    const hexMp3 = Array.from(fakeMp3, (b) => b.toString(16).padStart(2, "0")).join("");

    const capturedAuthHeaders: string[] = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      capturedAuthHeaders.push(headers.get("Authorization") ?? "");
      if (url.includes("bytedance.com")) {
        return new Response(JSON.stringify({ code: 3000, data: b64Mp3 }), { status: 200 });
      }
      return new Response(
        JSON.stringify({ base_resp: { status_code: 0 }, data: { audio: hexMp3 } }),
        {
          status: 200,
        },
      );
    };

    const volcAdapter = new HttpNeuralTtsAdapter(volcVendor, mockFetch);
    const mmAdapter = new HttpNeuralTtsAdapter(minimaxVendor, mockFetch);

    const volcChunk = await volcAdapter.synthesizeUtterance({
      ephemeralTaskId: "tsk_volc_1",
      text: "测试火山引擎合成。",
      targetLang: "zh-CN",
      voiceSlot: "HOST",
      emotion: "NEUTRAL",
    });
    const mmChunk = await mmAdapter.synthesizeUtterance({
      ephemeralTaskId: "tsk_mm_1",
      text: "测试海螺语音合成。",
      targetLang: "zh-CN",
      voiceSlot: "HOST",
      emotion: "NEUTRAL",
    });

    expect(Array.from(volcChunk.audioBytes)).toEqual(Array.from(fakeMp3));
    expect(Array.from(mmChunk.audioBytes)).toEqual(Array.from(fakeMp3));
    expect(capturedAuthHeaders[0]).toBe("Bearer;volc-cn-4321");
    expect(capturedAuthHeaders[1]).toBe("Bearer mm-cn-5566");
  });

  it("masks API keys in redacted status views and maintains author-consistent voice IDs", () => {
    const vendors = buildMockVendors();
    const firstVendor = vendors[0];
    if (!firstVendor) {
      throw new Error("Expected first vendor");
    }
    const redacted = redactTtsVendorConfig(firstVendor);
    expect(redacted.hasApiKey).toBe(true);
    expect(redacted.maskedKeyPreview).toBe("***1234");
    expect(JSON.stringify(redacted)).not.toContain("sk-global-openai-1234");
    expect(maskSecretPreview("")).toBe("");

    const assigner = new SessionVoiceAssigner("post_voice_test", 4);
    const assigned = assigner.assignSessionVoices([
      {
        unitId: "u1",
        authorId: "bob",
        isAnonymous: false,
        isOp: false,
        parentAuthorEntityId: null,
        precededByHostOrOp: true,
      },
      {
        unitId: "u2",
        authorId: "carol",
        isAnonymous: false,
        isOp: false,
        parentAuthorEntityId: "auth_bob",
        precededByHostOrOp: false,
      },
      {
        unitId: "u3",
        authorId: "bob",
        isAnonymous: false,
        isOp: false,
        parentAuthorEntityId: "auth_carol",
        precededByHostOrOp: false,
      },
    ]);
    const bobSlot = assigned.entitySlotMap.get("auth_bob");
    const carolSlot = assigned.entitySlotMap.get("auth_carol");
    expect(bobSlot).toBeDefined();
    expect(carolSlot).toBeDefined();
    expect(bobSlot).not.toBe(carolSlot);

    const resolvedEn = resolveVendorVoiceId(
      firstVendor.voiceMap,
      "COMMENT_SLOT_0",
      "en-US",
      "openai_speech",
    );
    expect(resolvedEn).toBe("fable");
  });

  it("supports DeepSeek Native TTS (/v1/tools/tts) and Gemini 3.8 TTS (/v1beta/interactions) with explicit voice selection", async () => {
    const wavBytes = new Uint8Array(createFakeWavBuffer(1500));
    const wavB64 = btoa(String.fromCharCode(...wavBytes));
    const streamingWavBytes = new Uint8Array(wavBytes);
    const streamingView = new DataView(
      streamingWavBytes.buffer,
      streamingWavBytes.byteOffset,
      streamingWavBytes.byteLength,
    );
    streamingView.setUint32(4, 0xffffffff, true);
    streamingView.setUint32(40, 0xffffffff, true);
    const seenRequests: { url: string; body: Record<string, unknown>; authHeader: string }[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      const headers = new Headers(init?.headers);
      const authHeader = headers.get("Authorization") ?? headers.get("x-goog-api-key") ?? "";
      seenRequests.push({ url, body, authHeader });

      if (url.endsWith("/v1/tools/tts")) {
        return new Response(streamingWavBytes, { status: 200 });
      }
      if (url.endsWith("/v1beta/interactions")) {
        return new Response(
          JSON.stringify({
            status: "completed",
            steps: [
              {
                type: "model_output",
                content: [{ type: "audio", mime_type: "audio/wav", data: wavB64 }],
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const deepseekAdapter = new HttpNeuralTtsAdapter(
      {
        id: "deepseek-tts-cn",
        displayName: "DeepSeek Native TTS",
        region: "CN-Region",
        protocol: "deepseek_tts",
        baseUrl: "https://api.deepseek.com/v1",
        apiKey: "sk-ds-tts-cn-test",
        modelId: "deepseek-tts-v1",
        enabled: true,
        priority: 3,
        voiceMap: { HOST_PRIMARY: "stella", OP_DEDICATED: "tide" },
        timeoutMs: 5000,
      },
      mockFetch,
    );

    const dsChunk = await deepseekAdapter.synthesizeUtterance({
      ephemeralTaskId: "tsk_ds_tts_1",
      text: "深度求索语音试听。",
      targetLang: "zh-CN",
      voiceSlot: "HOST_PRIMARY",
      emotion: "NEUTRAL",
      explicitVoiceId: "tide",
    });
    expect(dsChunk.durationMs).toBe(1500);
    const finalizedView = new DataView(
      dsChunk.audioBytes.buffer,
      dsChunk.audioBytes.byteOffset,
      dsChunk.audioBytes.byteLength,
    );
    expect(finalizedView.getUint32(4, true)).toBe(dsChunk.audioBytes.byteLength - 8);
    expect(finalizedView.getUint32(40, true)).toBe(dsChunk.audioBytes.byteLength - 44);
    expect(dsChunk.audioSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(seenRequests[0]?.url).toBe("https://api.deepseek.com/v1/tools/tts");
    expect(seenRequests[0]?.body.voice_id).toBe("tide");
    expect(seenRequests[0]?.authHeader).toBe("Bearer sk-ds-tts-cn-test");

    const geminiAdapter = new HttpNeuralTtsAdapter(
      {
        id: "gemini-tts-global",
        displayName: "Google Gemini 3.8 TTS",
        region: "Global-Region",
        protocol: "gemini_tts",
        baseUrl: "https://generativelanguage.googleapis.com",
        apiKey: "AIza-gem-tts-test",
        modelId: "models/gemini-3.8-flash-lite-tts",
        enabled: true,
        priority: 1,
        voiceMap: { HOST_PRIMARY: "Kore" },
        timeoutMs: 5000,
      },
      mockFetch,
    );

    const gemChunk = await geminiAdapter.synthesizeUtterance({
      ephemeralTaskId: "tsk_gem_tts_1",
      text: "Gemini 3.8 TTS audition check.",
      targetLang: "en-US",
      voiceSlot: "HOST_PRIMARY",
      emotion: "NEUTRAL",
      explicitVoiceId: "Puck",
    });
    expect(gemChunk.durationMs).toBe(1500);
    expect(seenRequests[1]?.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/interactions",
    );
    expect(seenRequests[1]?.body.model).toBe("gemini-3.8-flash-lite-tts");
    expect(seenRequests[1]?.authHeader).toBe("AIza-gem-tts-test");
    expect(seenRequests[1]?.body.generation_config).toEqual({
      speech_config: [{ voice: "Puck" }],
    });

    const badGemini = new HttpNeuralTtsAdapter(
      {
        id: "gemini-tts-bad",
        displayName: "Bad Gemini TTS",
        region: "Global-Region",
        protocol: "gemini_tts",
        baseUrl: "https://generativelanguage.googleapis.com",
        apiKey: "AIza-gem-tts-test",
        modelId: "gemini-3.8-flash-lite-tts",
        enabled: true,
        priority: 1,
        voiceMap: { HOST_PRIMARY: "Kore" },
        timeoutMs: 5000,
      },
      async () =>
        new Response(JSON.stringify({ steps: [{ type: "model_output", content: [] }] }), {
          status: 200,
        }),
    );
    await expect(
      badGemini.synthesizeUtterance({
        ephemeralTaskId: "tsk_gem_bad",
        text: "Test missing audio block.",
        targetLang: "en-US",
        voiceSlot: "HOST_PRIMARY",
        emotion: "NEUTRAL",
      }),
    ).rejects.toThrow("missing audio block");
  });

  it("includes Qwen multi-model TTS catalog preset and synthesizes audio via DashScope WS & HTTP protocols", async () => {
    const qwenPreset = TTS_VENDOR_CATALOG_PRESETS.find((p) => p.vendor_key === "qwen");
    expect(qwenPreset).toBeDefined();
    expect(qwenPreset?.default_region).toBe("CN-Region");
    const modelIds = qwenPreset?.models?.map((m) => m.model_id) ?? [];
    expect(modelIds.includes("qwen3-tts-flash")).toBe(true);
    expect(modelIds.includes("qwen-audio-3.1-tts-plus")).toBe(true);
    expect(modelIds.includes("qwen-audio-3.1-tts-flash")).toBe(true);
    const flashModel = qwenPreset?.models?.find((m) => m.model_id === "qwen3-tts-flash");
    const plusModel = qwenPreset?.models?.find((m) => m.model_id === "qwen-audio-3.1-tts-plus");
    expect(flashModel?.protocol).toBe("dashscope_http_tts");
    expect(flashModel?.default_billing.price_rate).toBe(0.8);
    expect(plusModel?.protocol).toBe("dashscope_http_tts");
    expect(plusModel?.default_base_url).toBe(
      "https://maas.qianwenaiapi.com/api/v1/services/audio/tts/SpeechSynthesizer",
    );
    expect(plusModel?.default_billing.price_rate).toBe(1.4);

    const seenActions: string[] = [];
    let seenUrl = "";
    let seenAuth = "";
    const part1 = new Uint8Array([0x49, 0x44, 0x33]);
    const part2 = new Uint8Array([0x04, 0x00, 0x00]);

    const mockWsFactory: TtsWebSocketFactory = (url, headers) => {
      seenUrl = url;
      seenAuth = headers.Authorization ?? "";
      const listeners = new Map<string, Array<(ev: unknown) => void>>();
      const emit = (type: string, ev: unknown) => {
        for (const fn of listeners.get(type) ?? []) {
          fn(ev);
        }
      };
      queueMicrotask(() => emit("open", undefined));
      return {
        binaryType: "blob",
        addEventListener(type: string, listener: (ev: never) => void) {
          const list = listeners.get(type) ?? [];
          list.push(listener as (ev: unknown) => void);
          listeners.set(type, list);
        },
        send(raw: string) {
          const parsed = JSON.parse(raw) as {
            header: { action: string; task_id: string };
            payload?: { model?: string; parameters?: { voice?: string } };
          };
          seenActions.push(parsed.header.action);
          if (parsed.header.action === "run-task") {
            expect(parsed.payload?.model).toBe("qwen-audio-3.1-tts-plus");
            expect(parsed.payload?.parameters?.voice).toBe("longanhuan_v3.1");
            queueMicrotask(() =>
              emit("message", {
                data: JSON.stringify({
                  header: { event: "task-started", task_id: parsed.header.task_id },
                }),
              }),
            );
          } else if (parsed.header.action === "finish-task") {
            queueMicrotask(() => {
              emit("message", { data: part1.buffer });
              emit("message", { data: part2.buffer });
              emit("message", {
                data: JSON.stringify({
                  header: { event: "task-finished", task_id: parsed.header.task_id },
                }),
              });
            });
          }
        },
        close() {
          // no-op
        },
      };
    };

    const qwenAdapter = new HttpNeuralTtsAdapter(
      {
        id: "qwen-tts-1",
        displayName: "千问 Qwen-Audio-3.1 TTS",
        region: "CN-Region",
        protocol: "dashscope_ws_tts",
        baseUrl: "wss://cn-beijing.maas.qianwenaiapi.com/api-ws/v1/inference",
        apiKey: "sk-qwen-ws-test-key",
        modelId: "qwen-audio-3.1-tts-plus",
        enabled: true,
        priority: 1,
        voiceMap: { HOST_PRIMARY: "longanhuan_v3.1" },
        timeoutMs: 5000,
      },
      fetch,
      mockWsFactory,
    );

    const chunk = await qwenAdapter.synthesizeUtterance({
      ephemeralTaskId: "tsk_qwen_ws_1",
      text: "你好，这是千问语音合成测试。",
      targetLang: "zh-CN",
      voiceSlot: "HOST_PRIMARY",
      emotion: "NEUTRAL",
    });

    expect(seenUrl).toBe("wss://cn-beijing.maas.qianwenaiapi.com/api-ws/v1/inference");
    expect(seenAuth).toBe("bearer sk-qwen-ws-test-key");
    expect(seenActions).toEqual(["run-task", "continue-task", "finish-task"]);
    expect(Array.from(chunk.audioBytes)).toEqual([0x49, 0x44, 0x33, 0x04, 0x00, 0x00]);

    const wavBytes = createFakeWavBuffer(950);
    let capturedBody = "";
    const mockHttpFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("multimodal-generation/generation")) {
        capturedBody = typeof init?.body === "string" ? init.body : "";
        return Response.json({
          output: { audio: { url: "https://cdn.example.test/qwen3-flash.wav" } },
        });
      }
      return url === "https://cdn.example.test/qwen3-flash.wav"
        ? new Response(wavBytes, { status: 200, headers: { "Content-Type": "audio/wav" } })
        : new Response("not found", { status: 404 });
    };

    const flashAdapter = new HttpNeuralTtsAdapter(
      {
        id: "qwen-http-1",
        displayName: "千问 Qwen3-TTS Flash",
        region: "CN-Region",
        protocol: "dashscope_http_tts",
        baseUrl:
          "https://cn-beijing.maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation",
        apiKey: "sk-qwen-http-key",
        modelId: "qwen3-tts-flash",
        enabled: true,
        priority: 1,
        voiceMap: { HOST_PRIMARY: "Cherry" },
        timeoutMs: 5000,
      },
      mockHttpFetch,
    );
    const httpChunk = await flashAdapter.synthesizeUtterance({
      ephemeralTaskId: "tsk_qwen_http_1",
      text: "测试千问 Qwen3-TTS Flash 语音合成。",
      targetLang: "zh-CN",
      voiceSlot: "HOST_PRIMARY",
      emotion: "NEUTRAL",
    });
    expect(capturedBody).toContain('"model":"qwen3-tts-flash"');
    expect(capturedBody).toContain('"voice":"Cherry"');
    expect(capturedBody).toContain('"language_type":"Chinese"');
    expect(httpChunk.durationMs).toBe(950);
  });

  it("supports Qwen-Audio SpeechSynthesizer HTTP API, prefers audio.url over raw PCM, and wraps raw PCM as WAV", async () => {
    const wavBytes = createFakeWavBuffer(1100);
    const seenRequests: Array<{ url: string; body: string }> = [];
    const mockFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.endsWith("/services/audio/tts/SpeechSynthesizer")) {
        seenRequests.push({ url, body: String(init?.body ?? "") });
        return Response.json({
          output: {
            audio: {
              data: btoa("RAW_PCM_SHOULD_NOT_WIN"),
              url: "https://cdn.example.test/speech-synth.wav",
            },
          },
        });
      }
      if (url === "https://cdn.example.test/speech-synth.wav") {
        return new Response(wavBytes, { status: 200, headers: { "Content-Type": "audio/wav" } });
      }
      return Response.json({
        output: { audio: { data: btoa("\x01\x02\x03\x04\x05\x06\x07\x08"), url: "" } },
      });
    };

    const synthAdapter = new HttpNeuralTtsAdapter(
      {
        id: "qwen-audio-http-1",
        displayName: "千问 Qwen-Audio-3.1 Flash HTTP",
        region: "CN-Region",
        protocol: "dashscope_http_tts",
        baseUrl: "https://maas.qianwenaiapi.com/api/v1/services/audio/tts/SpeechSynthesizer",
        apiKey: "sk-qwen-audio-key",
        modelId: "qwen-audio-3.1-tts-flash",
        enabled: true,
        priority: 1,
        voiceMap: { HOST_PRIMARY: "longanhuan_v3.1" },
        timeoutMs: 5000,
      },
      mockFetch,
    );
    const synthChunk = await synthAdapter.synthesizeUtterance({
      ephemeralTaskId: "tsk_qwen_synth_1",
      text: "测试千问 SpeechSynthesizer 非实时接口。",
      targetLang: "ja-JP",
      voiceSlot: "HOST_PRIMARY",
      emotion: "NEUTRAL",
    });
    expect(seenRequests[0]?.url).toBe(
      "https://maas.qianwenaiapi.com/api/v1/services/audio/tts/SpeechSynthesizer",
    );
    expect(seenRequests[0]?.body).toContain('"format":"mp3"');
    expect(seenRequests[0]?.body).toContain('"language_hints":["ja"]');
    expect(synthChunk.durationMs).toBe(1100);

    const pcmOnlyAdapter = new HttpNeuralTtsAdapter(
      {
        id: "qwen-pcm-only-1",
        displayName: "千问 Qwen3-TTS PCM Fallback",
        region: "CN-Region",
        protocol: "dashscope_http_tts",
        baseUrl: "https://cn-beijing.maas.qianwenaiapi.com/api/v1",
        apiKey: "sk-qwen-pcm-key",
        modelId: "qwen3-tts-flash",
        enabled: true,
        priority: 1,
        voiceMap: { HOST_PRIMARY: "Cherry" },
        timeoutMs: 5000,
      },
      mockFetch,
    );
    const pcmChunk = await pcmOnlyAdapter.synthesizeUtterance({
      ephemeralTaskId: "tsk_qwen_pcm_1",
      text: "测试裸 PCM 自动封装 WAV 头。",
      targetLang: "zh-CN",
      voiceSlot: "HOST_PRIMARY",
      emotion: "NEUTRAL",
    });
    expect(Array.from(pcmChunk.audioBytes.slice(0, 4))).toEqual([0x52, 0x49, 0x46, 0x46]);
    expect(Array.from(pcmChunk.audioBytes.slice(8, 12))).toEqual([0x57, 0x41, 0x56, 0x45]);
    expect(pcmChunk.audioBytes.byteLength).toBe(52);
  });

  it("routes by target language support and selects the cheapest compatible or fallback TTS model", () => {
    const deepseekPreset = TTS_VENDOR_CATALOG_PRESETS.find((p) => p.vendor_key === "deepseek_tts");
    const deepseekLangs = deepseekPreset?.models[0]?.supported_languages ?? [];
    expect(deepseekLangs.length).toBe(10);

    const vendors: CloudTtsVendorConfig[] = [
      {
        id: "deepseek-tts-1",
        displayName: "DeepSeek TTS",
        region: "Global-Region",
        protocol: "deepseek_tts",
        baseUrl: "https://api.deepseek.com",
        apiKey: "sk-ds-1234",
        modelId: "deepseek-tts-v1",
        enabled: true,
        priority: 1,
        voiceMap: { OP_DEDICATED: "tide" },
        supportedLanguages: deepseekLangs,
        billing: { currency: "USD", billing_mode: "PER_10K_CHARS", price_rate: 0.45 },
      },
      {
        id: "elevenlabs-expensive",
        displayName: "ElevenLabs Multilingual",
        region: "Global-Region",
        protocol: "elevenlabs",
        baseUrl: "https://api.elevenlabs.io",
        apiKey: "el-1234",
        modelId: "eleven_multilingual_v2",
        enabled: true,
        priority: 2,
        voiceMap: { OP_DEDICATED: "AZnzlk1XvdvUeBnXmlld" },
        supportedLanguages: ["en-US", "fr-FR", "de-DE", "es-ES", "zh-CN"],
        billing: { currency: "USD", billing_mode: "PER_10K_CHARS", price_rate: 3.0 },
      },
      {
        id: "openai-cheap-multilingual",
        displayName: "OpenAI TTS-1",
        region: "Global-Region",
        protocol: "openai_speech",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "sk-oa-1234",
        modelId: "tts-1",
        enabled: true,
        priority: 3,
        voiceMap: { OP_DEDICATED: "echo" },
        supportedLanguages: ["en-US", "fr-FR", "de-DE", "es-ES", "zh-CN"],
        billing: { currency: "USD", billing_mode: "PER_10K_CHARS", price_rate: 0.15 },
      },
    ];

    const router = new SessionTtsIntelligentRouter(vendors);
    const fallback = new MockTtsProvider({ name: "local-fallback" });

    // Cantonese (yue-HK): only DeepSeek explicitly supports yue-HK -> routes to DeepSeek
    const yueRoute = router.resolveRoute({
      deployRegion: "Global-Region",
      tier: "PRO",
      targetLang: "yue-HK",
      fallbackProvider: fallback,
    });
    expect(yueRoute.explanation.selectedProviderId).toBe("deepseek-tts-1");

    // French (fr-FR): DeepSeek does NOT support French; among supporting models, picks cheaper OpenAI over ElevenLabs
    const frRoute = router.resolveRoute({
      deployRegion: "Global-Region",
      tier: "PRO",
      targetLang: "fr-FR",
      fallbackProvider: fallback,
    });
    expect(frRoute.explanation.selectedProviderId).toBe("openai-cheap-multilingual");
    expect(frRoute.explanation.secondaryProviderId).toBe("elevenlabs-expensive");
    expect(
      frRoute.explanation.candidatesConsidered.find((c) => c.id === "deepseek-tts-1")?.reason,
    ).toBe("unsupported_language:fr-FR");

    // Swahili (sw-KE): none declare explicit support -> falls back to cheapest overall same-region vendor (OpenAI)
    const swRoute = router.resolveRoute({
      deployRegion: "Global-Region",
      tier: "PRO",
      targetLang: "sw-KE",
      fallbackProvider: fallback,
    });
    expect(swRoute.explanation.selectedProviderId).toBe("openai-cheap-multilingual");
    expect(swRoute.explanation.routeReason).toBe("cheapest_fallback_for_unsupported_language");
  });
});
