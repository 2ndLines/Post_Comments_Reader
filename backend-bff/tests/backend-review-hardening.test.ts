import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { HttpNeuralTtsAdapter } from "../src/adapters/cloud/multi-vendor-tts";
import { createSignedOrchestrateHeaders } from "../src/adapters/local";
import {
  DeterministicWavTtsProvider,
  MacOsSayTtsAdapter,
} from "../src/adapters/local/macos-say-tts";
import { PersistentQuotaLedger } from "../src/adapters/local/persistent-quota-ledger";
import {
  PersistentUserWorkspaceStore,
  type UserPostRecord,
} from "../src/adapters/local/persistent-user-workspace-store";
import {
  isPrivateOrBlockedHost,
  parseUserPostSource,
} from "../src/adapters/local/post-link-parser";
import { InMemoryQuotaLedger } from "../src/adapters/local/quota-ledger";
import { synthesizeSilentPcmWav } from "../src/domain/audio-format";
import { mergeRuntimeParams } from "../src/domain/runtime-params";
import { computeUnitSha256 } from "../src/domain/sha256";
import { sanitizeTtsInputText } from "../src/domain/tts-sanitizer";
import { createBffRuntime } from "../src/index";
import { createBffServer } from "../src/server";

function makeTempDir(prefix: string): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function buildSampleUserPost(sourceUrl: string): UserPostRecord {
  const nowMs = 1_760_000_000_000;
  return {
    post_id: "post_hardening_01",
    source_url: sourceUrl,
    source_domain: "example.com",
    title: "Example Post",
    cache_domain: "PRIVATE",
    status: "LINK_ADDED",
    created_at_ms: nowMs,
    updated_at_ms: nowMs,
    expires_at_ms: nowMs + 86_400_000,
    parsed_units: [],
    parsed_summary: null,
    script_lines: [],
    audio_slices: [],
  };
}

function verifyAllPcmSamplesZero(wavBytes: Uint8Array): boolean {
  if (wavBytes.byteLength <= 44) {
    return false;
  }
  const view = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  for (let offsetBytes = 44; offsetBytes + 1 < wavBytes.byteLength; offsetBytes += 2) {
    if (view.getInt16(offsetBytes, true) !== 0) {
      return false;
    }
  }
  return true;
}

describe("Backend Code-Review Security, Reliability, and Spec Hardening", () => {
  it("blocks orchestrator proxy access to resolve-linked-key and path traversal", async () => {
    const dataDir = makeTempDir("pcr-proxy-block-");
    let upstreamCalls = 0;
    try {
      const runtime = createBffRuntime({
        dynamicRegionRouting: true,
        dataDir,
        orchestratorUrl: "http://127.0.0.1:65432",
        fetchImpl: async () => {
          upstreamCalls += 1;
          return new Response(JSON.stringify({ ok: true }), { status: 200 });
        },
      });
      const resSecret = await runtime.app.request(
        "http://127.0.0.1/v2/ops/orchestrator/vendors/resolve-linked-key",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ region_code: "CN-Region" }),
        },
      );
      expect(resSecret.status).toBe(403);
      const secretBody = (await resSecret.json()) as { error_code: string };
      expect(secretBody.error_code).toBe("FORBIDDEN_PROXY_PATH");

      const resTraversal = await runtime.app.request(
        "http://127.0.0.1/v2/ops/orchestrator/vendors/..%2Fsecrets",
        { method: "GET" },
      );
      expect(resTraversal.status).toBe(403);
      expect(upstreamCalls).toBe(0);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("enforces exact CORS origin hostnames on the local BFF server", async () => {
    const dataDir = makeTempDir("pcr-cors-");
    const srv = createBffServer({ host: "127.0.0.1", port: 0, dataDir });
    try {
      const port = await srv.listen();
      const spoofing = await fetch(`http://127.0.0.1:${port}/healthz`, {
        headers: { Origin: "http://localhost.evil.com" },
      });
      expect(spoofing.status).toBe(200);
      expect(spoofing.headers.get("access-control-allow-origin")).toBeNull();

      const validLocal = await fetch(`http://127.0.0.1:${port}/healthz`, {
        headers: { Origin: "http://localhost:5179" },
      });
      expect(validLocal.headers.get("access-control-allow-origin")).toBe("http://localhost:5179");
    } finally {
      await srv.close();
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("prevents erased accounts from resurrecting full monthly quota across restarts", async () => {
    const runtimeParams = mergeRuntimeParams();
    const memLedger = new InMemoryQuotaLedger(runtimeParams);
    await memLedger.eraseUserLedger("usr_erase_mem");
    expect(await memLedger.getRemainingQuotaMs("usr_erase_mem", "PRO")).toBe(0);
    const memOutcome = await memLedger.precheckAndIncrementDaily("usr_erase_mem", "PRO");
    expect(memOutcome.allowed).toBe(false);
    expect(memOutcome.rejectCode).toBe("QUOTA_EXHAUSTED");

    const dataDir = makeTempDir("pcr-quota-erase-");
    try {
      const ledger1 = new PersistentQuotaLedger(dataDir, runtimeParams);
      ledger1.setRemainingQuotaMs("usr_erase_disk", 60_000, "PRO");
      await ledger1.eraseUserLedger("usr_erase_disk");

      const ledger2 = new PersistentQuotaLedger(dataDir, runtimeParams);
      expect(await ledger2.getRemainingQuotaMs("usr_erase_disk", "PRO")).toBe(0);
      const diskOutcome = await ledger2.precheckAndIncrementDaily("usr_erase_disk", "PRO");
      expect(diskOutcome.allowed).toBe(false);
      expect(diskOutcome.rejectCode).toBe("QUOTA_EXHAUSTED");
      const rawDisk = fs.readFileSync(path.join(dataDir, "quota_ledger.json"), "utf8");
      expect(rawDisk.includes("usr_erase_disk")).toBe(false);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("rejects erased accounts in POST /v2/ops/scripts/synthesize", async () => {
    const dataDir = makeTempDir("pcr-synth-erase-");
    try {
      const runtime = createBffRuntime({ dynamicRegionRouting: true, dataDir });
      const regRes = await runtime.app.request("http://127.0.0.1/v2/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "erased_synth@example.com",
          home_region: "Global-Region",
          subscription_tier: "PRO",
        }),
      });
      expect(regRes.status).toBe(201);
      const regJson = (await regRes.json()) as {
        user: {
          account_id: string;
        };
        session: { access_token: string; hmac_signing_key: string };
      };
      const uid = regJson.user.account_id;

      const eraseHeaders = await createSignedOrchestrateHeaders({
        method: "DELETE",
        path: "/v2/account/erasure",
        regionCode: "Global-Region",
        bodyText: "",
        userId: uid,
        homeRegion: "Global-Region",
        subscriptionTier: "PRO",
      });
      const eraseRes = await runtime.app.request("http://127.0.0.1/v2/account/erasure", {
        method: "DELETE",
        headers: eraseHeaders,
      });
      expect(eraseRes.status).toBe(200);

      const synthBody = JSON.stringify({
        post_id: "p1",
        source_domain: "www.reddit.com",
        client_cache_domain: "PUBLIC",
        target_lang: "zh-CN",
        tts_mode: "macos",
        lines: [
          {
            line_seq: 1,
            utterance_id: "u1",
            utterance_kind: "HOST_TRANSITION",
            voice_slot: "HOST_PRIMARY",
            emotion: "NEUTRAL",
            pause_before_ms: 250,
            display_text: "Hello test",
          },
        ],
      });
      const synthHeaders = await createSignedOrchestrateHeaders({
        method: "POST",
        path: "/v2/ops/tts/synthesize-script",
        regionCode: "Global-Region",
        bodyText: synthBody,
        userId: uid,
        homeRegion: "Global-Region",
        subscriptionTier: "PRO",
      });
      const synthRes = await runtime.app.request("http://127.0.0.1/v2/ops/tts/synthesize-script", {
        method: "POST",
        headers: synthHeaders,
        body: synthBody,
      });
      expect(synthRes.status).toBe(401);
      const errBody = (await synthRes.json()) as { error_code: string };
      expect(errBody.error_code).toBe("ACCOUNT_ERASED");
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("blocks IPv4-mapped IPv6, unsafe redirects, huge HTML bodies, and bad HTML entities", async () => {
    expect(isPrivateOrBlockedHost("[::ffff:127.0.0.1]")).toBe(true);
    expect(isPrivateOrBlockedHost("::ffff:7f00:1")).toBe(true);
    expect(isPrivateOrBlockedHost("100.64.0.1")).toBe(true);

    const redirectRes = await parseUserPostSource({
      post: buildSampleUserPost("https://public.example.com/post/1"),
      fetchImpl: async () =>
        new Response(null, {
          status: 302,
          headers: { location: "http://127.0.0.1:8080/internal-admin" },
        }),
      nowMs: 1_760_000_000_000,
      traceId: "trc_redirect_ssrf",
    });
    expect(redirectRes.ok).toBe(false);
    if (!redirectRes.ok) {
      expect(redirectRes.error.status).toBe(403);
      expect(redirectRes.error.error_code).toBe("BLOCKED_PRIVATE_HOST");
    }

    const hugeEntityRes = await parseUserPostSource({
      post: buildSampleUserPost("https://public.example.com/post/2"),
      fetchImpl: async () =>
        new Response(
          "<html><title>Title &#99999999; &#x110000;</title><body><p>Valid text</p></body></html>",
          { status: 200 },
        ),
      nowMs: 1_760_000_000_000,
      traceId: "trc_entity_safe",
    });
    expect(hugeEntityRes.ok).toBe(true);
    if (hugeEntityRes.ok) {
      expect(hugeEntityRes.value.title.startsWith("Title")).toBe(true);
    }

    let canceledLargeStream = false;
    const hugeStream = new ReadableStream<Uint8Array>({
      pull(controller) {
        const chunk = new Uint8Array(600_000);
        chunk.fill(65); // 'A'
        controller.enqueue(chunk);
      },
      cancel() {
        canceledLargeStream = true;
      },
    });
    const cappedRes = await parseUserPostSource({
      post: buildSampleUserPost("https://public.example.com/post/3"),
      fetchImpl: async () => new Response(hugeStream, { status: 200 }),
      nowMs: 1_760_000_000_000,
      traceId: "trc_huge_stream",
    });
    expect(cappedRes.ok).toBe(true);
    expect(canceledLargeStream).toBe(true);
  });

  it("emits true silent PCM WAV for pure-Emoji TTS and patches streaming zero/overflow WAV headers", async () => {
    const pureSilent = synthesizeSilentPcmWav({ durationMs: 300 });
    expect(verifyAllPcmSamplesZero(pureSilent)).toBe(true);

    expect(sanitizeTtsInputText("abcdef", 4, 0)).toBe("abcd");

    const macSay = new MacOsSayTtsAdapter();
    const macSilent = await macSay.synthesizeUtterance({
      ephemeralTaskId: "tsk_emoji_mac",
      text: "🤓😂🔥",
      targetLang: "zh-CN",
      voiceSlot: "HOST_PRIMARY",
      emotion: "NEUTRAL",
    });
    expect(verifyAllPcmSamplesZero(macSilent.audioBytes)).toBe(true);

    const detFallback = new DeterministicWavTtsProvider();
    const detSilent = await detFallback.synthesizeUtterance({
      ephemeralTaskId: "tsk_emoji_det",
      text: "🤓😂🔥",
      targetLang: "zh-CN",
      voiceSlot: "HOST_PRIMARY",
      emotion: "NEUTRAL",
    });
    expect(verifyAllPcmSamplesZero(detSilent.audioBytes)).toBe(true);

    const streamingRaw = synthesizeSilentPcmWav({ durationMs: 500 });
    const rawView = new DataView(
      streamingRaw.buffer,
      streamingRaw.byteOffset,
      streamingRaw.byteLength,
    );
    rawView.setUint32(4, 0, true);
    rawView.setUint32(40, 0, true);

    const httpAdapter = new HttpNeuralTtsAdapter(
      {
        id: "ds-tts",
        displayName: "DeepSeek TTS",
        region: "CN-Region",
        protocol: "openai_speech",
        baseUrl: "https://tts.example.invalid/v1",
        apiKey: "sk-tts-test-key",
        modelId: "tts-1",
        enabled: true,
        priority: 1,
        voiceMap: { HOST_PRIMARY: "alloy" },
      },
      async () => new Response(streamingRaw.slice().buffer, { status: 200 }),
    );
    const httpEmojiSilent = await httpAdapter.synthesizeUtterance({
      ephemeralTaskId: "tsk_emoji_http",
      text: "🤓🔥",
      targetLang: "zh-CN",
      voiceSlot: "HOST_PRIMARY",
      emotion: "NEUTRAL",
    });
    expect(verifyAllPcmSamplesZero(httpEmojiSilent.audioBytes)).toBe(true);

    const patchedChunk = await httpAdapter.synthesizeUtterance({
      ephemeralTaskId: "tsk_wav_patch",
      text: "你好世界",
      targetLang: "zh-CN",
      voiceSlot: "HOST_PRIMARY",
      emotion: "NEUTRAL",
    });
    const patchedView = new DataView(
      patchedChunk.audioBytes.buffer,
      patchedChunk.audioBytes.byteOffset,
      patchedChunk.audioBytes.byteLength,
    );
    expect(patchedView.getUint32(4, true)).toBe(patchedChunk.audioBytes.byteLength - 8);
    expect(patchedView.getUint32(40, true)).toBe(patchedChunk.audioBytes.byteLength - 44);
  });

  it("checks TTS executor before FUP increment and rejects tampered SAME_LANG_VERBATIM text_sha256", async () => {
    const dataDir = makeTempDir("pcr-synth-fup-");
    try {
      const runtime = createBffRuntime({ dynamicRegionRouting: true, dataDir });
      const regRes = await runtime.app.request("http://127.0.0.1/v2/auth/register", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "fup_order@example.com",
          home_region: "Global-Region",
          subscription_tier: "PRO",
        }),
      });
      expect(regRes.status).toBe(201);
      const regJson = (await regRes.json()) as { user: { account_id: string } };
      const uid = regJson.user.account_id;

      const badVendorBody = JSON.stringify({
        post_id: "p_bad_vendor",
        source_domain: "www.reddit.com",
        client_cache_domain: "PUBLIC",
        target_lang: "zh-CN",
        tts_mode: "vendor",
        vendor_id: "non_existent_vendor",
        lines: [
          {
            line_seq: 1,
            utterance_id: "u1",
            utterance_kind: "HOST_TRANSITION",
            voice_slot: "HOST_PRIMARY",
            emotion: "NEUTRAL",
            pause_before_ms: 250,
            display_text: "Hello test",
          },
        ],
      });
      const badVendorHeaders = await createSignedOrchestrateHeaders({
        method: "POST",
        path: "/v2/ops/tts/synthesize-script",
        regionCode: "Global-Region",
        bodyText: badVendorBody,
        userId: uid,
        homeRegion: "Global-Region",
        subscriptionTier: "PRO",
      });
      const badVendorRes = await runtime.app.request(
        "http://127.0.0.1/v2/ops/tts/synthesize-script",
        {
          method: "POST",
          headers: badVendorHeaders,
          body: badVendorBody,
        },
      );
      expect(badVendorRes.status).toBe(404);
      const badVendorJson = (await badVendorRes.json()) as { error_code: string };
      expect(badVendorJson.error_code).toBe("TTS_VENDOR_NOT_FOUND");
      const usageAfterInvalid = await runtime.ports.quotaLedger.inspectAccountForTest(uid);
      expect(usageAfterInvalid.dailyCallsUsed).toBe(0);

      const expectedSha = computeUnitSha256("u_post_1", "op_author", "Original verbatim text");
      expect(expectedSha.length).toBe(64);
      const tamperedBody = JSON.stringify({
        post_id: "p_tamper_sha",
        source_domain: "www.reddit.com",
        client_cache_domain: "PUBLIC",
        target_lang: "zh-CN",
        tts_mode: "macos",
        lines: [
          {
            line_seq: 1,
            utterance_id: "u_tamper",
            utterance_kind: "SAME_LANG_VERBATIM",
            unit_id: "u_post_1",
            author_id: "op_author",
            text_sha256: expectedSha,
            voice_slot: "OP_DEDICATED",
            emotion: "NEUTRAL",
            pause_before_ms: 250,
            display_text: "Tampered text",
          },
        ],
      });
      const tamperedHeaders = await createSignedOrchestrateHeaders({
        method: "POST",
        path: "/v2/ops/tts/synthesize-script",
        regionCode: "Global-Region",
        bodyText: tamperedBody,
        userId: uid,
        homeRegion: "Global-Region",
        subscriptionTier: "PRO",
      });
      const tamperedRes = await runtime.app.request(
        "http://127.0.0.1/v2/ops/tts/synthesize-script",
        {
          method: "POST",
          headers: tamperedHeaders,
          body: tamperedBody,
        },
      );
      expect(tamperedRes.status).toBe(422);
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("handles malformed percent-encoding in post URLs and removes evicted post audio files from disk", () => {
    const dataDir = makeTempDir("pcr-ws-evict-");
    let tick = 1_760_000_000_000;
    try {
      const store = new PersistentUserWorkspaceStore(dataDir, () => {
        tick += 1000;
        return tick;
      });
      const badLinkRes = store.addPostLink(
        "usr_ws_1",
        { source_url: "https://example.com/posts/%E0%A4%A/broken" },
        "PRIVATE",
        "trc_bad_uri",
      );
      expect(badLinkRes.ok).toBe(true);

      const firstRecord = store.recordSynthesizedPost({
        accountId: "usr_ws_1",
        postId: "post_oldest",
        sourceDomain: "example.com",
        cacheDomain: "PRIVATE",
        lines: [
          {
            line_seq: 1,
            utterance_id: "u1",
            utterance_kind: "HOST_TRANSITION",
            voice_slot: "HOST_PRIMARY",
            emotion: "NEUTRAL",
            pause_before_ms: 200,
            display_text: "Oldest post line",
          },
        ],
        slices: [
          {
            line_seq: 1,
            utterance_id: "u1",
            voice_slot: "HOST_PRIMARY",
            voice_used: "mock",
            provider_used: "mock",
            mime_type: "audio/wav",
            duration_ms: 500,
            audio_bytes: new Uint8Array([1, 2, 3, 4]),
            cache_hit: false,
            cost_cny: 0,
          },
        ],
      });
      const oldAudioKey = firstRecord.audio_slices[0]?.audio_file_key ?? "";
      expect(oldAudioKey.length).toBeGreaterThan(0);
      expect(store.readAudioSliceBytes("usr_ws_1", oldAudioKey)).not.toBeNull();

      for (let i = 0; i < 100; i += 1) {
        store.addPostLink(
          "usr_ws_1",
          { source_url: `https://example.com/posts/item_${i}` },
          "PRIVATE",
          `trc_add_${i}`,
        );
      }

      expect(store.readAudioSliceBytes("usr_ws_1", oldAudioKey)).toBeNull();
    } finally {
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
