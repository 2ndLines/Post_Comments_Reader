import { describe, expect, it } from "vitest";
import {
  type CloudTtsVendorConfig,
  HttpNeuralTtsAdapter,
  SessionTtsIntelligentRouter,
  maskSecretPreview,
  redactTtsVendorConfig,
  resolveVendorVoiceId,
} from "../src/adapters/cloud/multi-vendor-tts";
import { MockTtsProvider } from "../src/adapters/local/mock-tts-provider";
import { InMemoryObservabilitySink } from "../src/adapters/local/observability";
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
});
