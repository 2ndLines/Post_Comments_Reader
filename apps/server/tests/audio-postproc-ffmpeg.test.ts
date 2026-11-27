import { computeUnitHashV2 } from "@pcr/canonical-spec";
import { describe, expect, it } from "vitest";
import {
  AudioPostProcessor,
  HedgedTtsGateway,
  TtsAbortedError,
  TtsUnavailableFallbackError,
  buildAudioSliceCacheKey,
  computePreAacLimiterLinearThreshold,
  measureAudioLoudness,
  normalizeStreamingWavHeader,
  parseWavDurationMs,
  prepareTtsSynthesisInput,
  readAudioProbeInfo,
  resolvePrimaryVoiceBinding,
} from "../src/modules/tts-substrate/index.ts";
import {
  assembleRegionConfigBundle,
  loadAllVersionedConfigs,
  loadRegionConfigSet,
} from "../src/platform/config/config-loader.ts";

function buildHotSyntheticPcmWav(params: {
  readonly durationMs: number;
  readonly sampleRateHz: number;
  readonly amplitude: number;
  readonly streamingOverflowHeader?: boolean;
}): Uint8Array {
  const sampleCount = Math.round((params.durationMs / 1000) * params.sampleRateHz);
  const dataBytes = sampleCount * 2;
  const buffer = new ArrayBuffer(44 + dataBytes);
  const out = new Uint8Array(buffer);
  const view = new DataView(buffer);

  const writeTag = (offset: number, tag: string): void => {
    for (let i = 0; i < 4; i += 1) {
      out[offset + i] = tag.charCodeAt(i);
    }
  };

  writeTag(0, "RIFF");
  view.setUint32(4, params.streamingOverflowHeader ? 0xffffffff : 36 + dataBytes, true);
  writeTag(8, "WAVE");
  writeTag(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, params.sampleRateHz, true);
  view.setUint32(28, params.sampleRateHz * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeTag(36, "data");
  view.setUint32(40, params.streamingOverflowHeader ? 0xffffffff : dataBytes, true);

  const twoPiOverSr = (2 * Math.PI) / params.sampleRateHz;
  for (let i = 0; i < sampleCount; i += 1) {
    const sampleFloat =
      params.amplitude *
      (0.75 * Math.sin(i * twoPiOverSr * 440) + 0.35 * Math.sin(i * twoPiOverSr * 1320));
    const clamped = Math.max(-1, Math.min(1, sampleFloat));
    view.setInt16(44 + i * 2, Math.round(clamped * 32767), true);
  }
  return out;
}

describe("Versioned YAML config loading via @pcr/config-schema", () => {
  it("loads and strictly validates all CN and Global config YAML files and assembles valid ConfigBundlePayloads", () => {
    const allConfigs = loadAllVersionedConfigs();
    expect(allConfigs.cn.creditRates.region_code).toBe("CN-Region");
    expect(allConfigs.intl.creditRates.region_code).toBe("Global-Region");
    expect(allConfigs.cn.vendorPricing.llm_vendors.length).toBeGreaterThan(0);
    expect(allConfigs.intl.vendorPricing.tts_vendors.length).toBeGreaterThan(0);
    expect(allConfigs.cn.voices.voices.every((v) => v.peak_limit_dbtp <= -1.0)).toBe(true);
    expect(allConfigs.intl.voices.voices.every((v) => v.peak_limit_dbtp <= -1.0)).toBe(true);
    expect(allConfigs.cn.quotas.charge_shared_cache_hit).toBe(true);
    expect(allConfigs.cn.ops.require_maker_checker).toBe(false);
    expect(allConfigs.cn.runtime.low_water_sec).toBeLessThan(
      allConfigs.cn.runtime.window_ahead_sec,
    );
    expect(allConfigs.cn.runtime.hedge_ms).toBeLessThan(allConfigs.cn.runtime.tts_timeout_ms);

    const cnBundle = assembleRegionConfigBundle({
      regionCode: "CN-Region",
      configVersion: "2026.11.27-cn",
      gitSha: "0123456789abcdef0123456789abcdef01234567",
      createdAtEpochMs: 1_764_200_000_000,
    });
    expect(cnBundle.region_code).toBe("CN-Region");

    const intlBundle = assembleRegionConfigBundle({
      regionCode: "Global-Region",
      configVersion: "2026.11.27-intl",
      gitSha: "0123456789abcdef0123456789abcdef01234567",
      createdAtEpochMs: 1_764_200_000_000,
    });
    expect(intlBundle.region_code).toBe("Global-Region");
  });
});

describe("TTS sanitizer, serverTextSha256 recomputation & streaming WAV header normalization", () => {
  it("sanitizes SSML/emoji/control chars without mutating displayText and recomputes serverTextSha256", () => {
    const rawDisplay = 'Check <break time="5s"/> version 2.0 🔥🔥 with #1 priority!!!!!!!!!';
    const prepared = prepareTtsSynthesisInput({
      unitId: "u_san_1",
      authorId: "author_san",
      displayText: rawDisplay,
    });

    expect(prepared.displayText).toBe(rawDisplay);
    expect(prepared.sanitizedTtsText).not.toContain("<break");
    expect(prepared.sanitizedTtsText).not.toContain("🔥");
    expect(prepared.sanitizedTtsText).toContain("2.0");
    expect(prepared.sanitizedTtsText).toContain("#1");
    expect(prepared.sanitizedTtsText).toContain("!!!");
    expect(prepared.sanitizedTtsText).not.toContain("!!!!");
    expect(prepared.serverTextSha256).toBe(
      computeUnitHashV2({
        unitId: "u_san_1",
        authorId: "author_san",
        cleanText: prepared.sanitizedTtsText,
      }),
    );
    expect(prepared.serverTextSha256).not.toBe(
      computeUnitHashV2({
        unitId: "u_san_1",
        authorId: "author_san",
        cleanText: rawDisplay,
      }),
    );

    // Hardening: arbitrary-length (>260 chars) XML/SSML tag and stray > / < must be stripped
    const longAttr = "a".repeat(300);
    const longTagInput = `<speak attr="${longAttr}">hello</speak> > world <unclosed_tag`;
    const preparedLong = prepareTtsSynthesisInput({
      unitId: "u_san_long",
      authorId: "author_san",
      displayText: longTagInput,
    });
    expect(preparedLong.displayText).toBe(longTagInput);
    expect(preparedLong.sanitizedTtsText).toBe("hello world unclosed_tag");
    expect(preparedLong.sanitizedTtsText).not.toContain("<");
    expect(preparedLong.sanitizedTtsText).not.toContain(">");

    // Hardening: strictly linear-time escaped XML tag stripping on 5,000 unclosed &lt; (no &gt;) and valid escaped tags
    const unclosedStorm = `${"&lt;".repeat(5_000)}linear_unclosed_ok`;
    const t0 = Date.now();
    const preparedStorm = prepareTtsSynthesisInput({
      unitId: "u_san_escaped_storm",
      authorId: "author_san",
      displayText: unclosedStorm,
    });
    expect(Date.now() - t0).toBeLessThan(100);
    expect(preparedStorm.sanitizedTtsText).toBe("linear_unclosed_ok");

    const preparedValidEscaped = prepareTtsSynthesisInput({
      unitId: "u_san_escaped_valid",
      authorId: "author_san",
      displayText: 'before &lt;speak rate="fast"&gt;middle&lt;/speak&gt; after',
    });
    expect(preparedValidEscaped.sanitizedTtsText).toBe("before middle after");
  });

  it("normalizes 0xFFFFFFFF streaming WAV RIFF/data headers so duration never overflows", () => {
    const brokenWav = buildHotSyntheticPcmWav({
      durationMs: 1_000,
      sampleRateHz: 24_000,
      amplitude: 0.4,
      streamingOverflowHeader: true,
    });

    const fixedWav = normalizeStreamingWavHeader(brokenWav);
    const view = new DataView(fixedWav.buffer, fixedWav.byteOffset, fixedWav.byteLength);
    expect(view.getUint32(4, true)).toBe(fixedWav.byteLength - 8);
    expect(view.getUint32(40, true)).toBe(fixedWav.byteLength - 44);
    expect(parseWavDurationMs(fixedWav)).toBe(1_000);
  });
});

describe("HedgedTtsGateway voice binding, hedging, failover & callerSource circuit breaker isolation", () => {
  it("resolves concrete providerId + resolvedVoiceId before cache key construction, triggers hedge & tracks hedgedExtraChars", async () => {
    const cnConfig = loadRegionConfigSet("CN-Region");
    const primaryBinding = resolvePrimaryVoiceBinding(cnConfig.voices, "HOST_PRIMARY", "zh-CN");
    expect(primaryBinding.providerId).toBe("dashscope");
    expect(primaryBinding.resolvedVoiceId).not.toBe("HOST_PRIMARY");

    const keyA = buildAudioSliceCacheKey({
      serverTextSha256: "a".repeat(64),
      targetLang: "zh-CN",
      providerId: primaryBinding.providerId,
      resolvedVoiceId: primaryBinding.resolvedVoiceId,
      emotion: "NEUTRAL",
      regionWatermarkProfile: "CN-Region:deep_synthesis_v1",
      audioCodecProfile: "aac_lc_24k_mono_64k",
    });
    const keyB = buildAudioSliceCacheKey({
      serverTextSha256: "a".repeat(64),
      targetLang: "zh-CN",
      providerId: "volcengine",
      resolvedVoiceId: "zh_female_shuangkuaisisi_moon_bigtts",
      emotion: "NEUTRAL",
      regionWatermarkProfile: "CN-Region:deep_synthesis_v1",
      audioCodecProfile: "aac_lc_24k_mono_64k",
    });
    expect(keyA).not.toBe(keyB);

    const gateway = new HedgedTtsGateway({
      hedgeMs: 25,
      ttsTimeoutMs: 500,
      cbFailThreshold: 2,
      cbCoolMs: 30_000,
    });

    const slowWav = buildHotSyntheticPcmWav({
      durationMs: 400,
      sampleRateHz: 24_000,
      amplitude: 0.3,
    });
    const fastWav = buildHotSyntheticPcmWav({
      durationMs: 400,
      sampleRateHz: 24_000,
      amplitude: 0.3,
    });

    const hedgedResult = await gateway.synthesize({
      ephemeralTaskId: "task_hedge_01",
      callerSource: "client_stream_tts",
      sanitizedText: "Hello hedge test",
      billedChars: 16,
      targetLang: "zh-CN",
      emotion: "NEUTRAL",
      candidates: [
        {
          providerId: "dashscope",
          modelId: "cosyvoice-v2",
          resolvedVoiceId: "longxiaochun_v2",
          gainDb: -1.5,
          peakLimitDbtp: -1.0,
          adapter: async (_req, signal) => {
            await new Promise<void>((resolve, reject) => {
              const t = setTimeout(resolve, 180);
              signal.addEventListener(
                "abort",
                () => {
                  clearTimeout(t);
                  reject(new Error("ABORTED"));
                },
                { once: true },
              );
            });
            return { audioBytes: slowWav, contentType: "audio/wav" };
          },
        },
        {
          providerId: "volcengine",
          modelId: "seed-tts-1.0",
          resolvedVoiceId: "zh_female_shuangkuaisisi_moon_bigtts",
          gainDb: -1.0,
          peakLimitDbtp: -1.0,
          adapter: async () => ({ audioBytes: fastWav, contentType: "audio/wav" }),
        },
      ],
    });

    expect(hedgedResult.providerId).toBe("volcengine");
    expect(hedgedResult.failoverFrom).toBe("dashscope");
    expect(hedgedResult.hedgedExtraChars).toBe(16);
  });

  it("isolates workbench_tts_audition circuit failures from production client_stream_tts and throws SERVER_TTS_UNAVAILABLE_FALLBACK when all fail", async () => {
    const gateway = new HedgedTtsGateway({
      hedgeMs: 20,
      ttsTimeoutMs: 300,
      cbFailThreshold: 2,
      cbCoolMs: 60_000,
    });
    const okWav = buildHotSyntheticPcmWav({
      durationMs: 300,
      sampleRateHz: 24_000,
      amplitude: 0.25,
    });

    // Trip circuit breaker under workbench_tts_audition twice
    for (let i = 0; i < 2; i += 1) {
      await expect(
        gateway.synthesize({
          ephemeralTaskId: `task_audition_${i}`,
          callerSource: "workbench_tts_audition",
          sanitizedText: "Audition fail",
          billedChars: 13,
          targetLang: "zh-CN",
          emotion: "NEUTRAL",
          candidates: [
            {
              providerId: "dashscope",
              modelId: "cosyvoice-v2",
              resolvedVoiceId: "longxiaochun_v2",
              gainDb: -1.5,
              peakLimitDbtp: -1.0,
              adapter: async () => {
                throw new Error("UPSTREAM_503");
              },
            },
          ],
        }),
      ).rejects.toBeInstanceOf(TtsUnavailableFallbackError);
    }

    expect(gateway.circuitBreaker.getState("workbench_tts_audition", "dashscope").state).toBe(
      "OPEN",
    );
    expect(gateway.circuitBreaker.getState("client_stream_tts", "dashscope").state).toBe("CLOSED");

    // Production client_stream_tts MUST STILL SUCCEED immediately!
    const prodRes = await gateway.synthesize({
      ephemeralTaskId: "task_prod_ok",
      callerSource: "client_stream_tts",
      sanitizedText: "Production ok",
      billedChars: 13,
      targetLang: "zh-CN",
      emotion: "NEUTRAL",
      candidates: [
        {
          providerId: "dashscope",
          modelId: "cosyvoice-v2",
          resolvedVoiceId: "longxiaochun_v2",
          gainDb: -1.5,
          peakLimitDbtp: -1.0,
          adapter: async () => ({ audioBytes: okWav, contentType: "audio/wav" }),
        },
      ],
    });
    expect(prodRes.providerId).toBe("dashscope");
    expect(prodRes.hedgedExtraChars).toBe(0);
  });

  it("rejects promptly with TtsAbortedError without deadlock or breaker penalty when external AbortSignal fires before hedgeMs", async () => {
    const gateway = new HedgedTtsGateway({
      hedgeMs: 200,
      ttsTimeoutMs: 2_000,
      cbFailThreshold: 2,
      cbCoolMs: 60_000,
    });
    const abortCtrl = new AbortController();
    const okWav = buildHotSyntheticPcmWav({
      durationMs: 300,
      sampleRateHz: 24_000,
      amplitude: 0.25,
    });

    const startedMs = Date.now();
    const abortTimer = setTimeout(() => abortCtrl.abort(), 20);
    try {
      await expect(
        gateway.synthesize({
          ephemeralTaskId: "task_abort_before_hedge",
          callerSource: "client_stream_tts",
          sanitizedText: "Abort before hedge fires",
          billedChars: 24,
          targetLang: "zh-CN",
          emotion: "NEUTRAL",
          signal: abortCtrl.signal,
          candidates: [
            {
              providerId: "dashscope",
              modelId: "cosyvoice-v2",
              resolvedVoiceId: "longxiaochun_v2",
              gainDb: -1.5,
              peakLimitDbtp: -1.0,
              adapter: async (_req, signal) => {
                await new Promise<void>((resolve, reject) => {
                  const t = setTimeout(resolve, 1_500);
                  signal.addEventListener(
                    "abort",
                    () => {
                      clearTimeout(t);
                      reject(new Error("PRIMARY_ABORTED"));
                    },
                    { once: true },
                  );
                });
                return { audioBytes: okWav, contentType: "audio/wav" };
              },
            },
            {
              providerId: "volcengine",
              modelId: "seed-tts-1.0",
              resolvedVoiceId: "zh_female_shuangkuaisisi_moon_bigtts",
              gainDb: -1.0,
              peakLimitDbtp: -1.0,
              adapter: async () => ({ audioBytes: okWav, contentType: "audio/wav" }),
            },
          ],
        }),
      ).rejects.toBeInstanceOf(TtsAbortedError);
    } finally {
      clearTimeout(abortTimer);
    }

    const elapsedMs = Date.now() - startedMs;
    expect(elapsedMs).toBeLessThan(180);
    expect(gateway.circuitBreaker.getState("client_stream_tts", "dashscope").failureCount).toBe(0);
    expect(gateway.circuitBreaker.getState("client_stream_tts", "volcengine").failureCount).toBe(0);
  }, 1_500);

  it("increments circuit breaker failures and opens breaker on repeated ttsTimeoutMs timeouts without polluting other callerSources", async () => {
    const gateway = new HedgedTtsGateway({
      hedgeMs: 15,
      ttsTimeoutMs: 40,
      cbFailThreshold: 2,
      cbCoolMs: 60_000,
    });
    const okWav = buildHotSyntheticPcmWav({
      durationMs: 300,
      sampleRateHz: 24_000,
      amplitude: 0.25,
    });

    const hangingAdapter = async (
      _req: unknown,
      signal: AbortSignal,
    ): Promise<{ readonly audioBytes: Uint8Array; readonly contentType: string }> => {
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, 1_000);
        signal.addEventListener(
          "abort",
          () => {
            clearTimeout(t);
            reject(new Error("TIMED_OUT_ABORT"));
          },
          { once: true },
        );
      });
      return { audioBytes: okWav, contentType: "audio/wav" };
    };

    for (let i = 0; i < 2; i += 1) {
      await expect(
        gateway.synthesize({
          ephemeralTaskId: `task_timeout_${i}`,
          callerSource: "client_stream_tts",
          sanitizedText: "Hanging upstream provider",
          billedChars: 25,
          targetLang: "zh-CN",
          emotion: "NEUTRAL",
          candidates: [
            {
              providerId: "dashscope",
              modelId: "cosyvoice-v2",
              resolvedVoiceId: "longxiaochun_v2",
              gainDb: -1.5,
              peakLimitDbtp: -1.0,
              adapter: hangingAdapter,
            },
            {
              providerId: "volcengine",
              modelId: "seed-tts-1.0",
              resolvedVoiceId: "zh_female_shuangkuaisisi_moon_bigtts",
              gainDb: -1.0,
              peakLimitDbtp: -1.0,
              adapter: hangingAdapter,
            },
          ],
        }),
      ).rejects.toBeInstanceOf(TtsUnavailableFallbackError);
    }

    const dashState = gateway.circuitBreaker.getState("client_stream_tts", "dashscope");
    const volcState = gateway.circuitBreaker.getState("client_stream_tts", "volcengine");
    expect(dashState.failureCount).toBe(2);
    expect(dashState.state).toBe("OPEN");
    expect(volcState.failureCount).toBe(2);
    expect(volcState.state).toBe("OPEN");

    // Other callerSource MUST remain isolated (CLOSED, 0 failures)
    const otherState = gateway.circuitBreaker.getState("workbench_tts_audition", "dashscope");
    expect(otherState.failureCount).toBe(0);
    expect(otherState.state).toBe("CLOSED");
  }, 2_000);
});

describe("Real FFmpeg AudioPostProcessor acoustic limiting, dual-region watermark & AAC (.m4a) encoding", () => {
  it("runs real host ffmpeg on hot PCM WAV (including 0xFFFFFFFF streaming header), limits truePeakDbtp <= -1.0, embeds dual-region metadata watermark, and outputs valid AAC (.m4a)", async () => {
    const hotStreamingWav = buildHotSyntheticPcmWav({
      durationMs: 1_200,
      sampleRateHz: 24_000,
      amplitude: 0.98,
      streamingOverflowHeader: true,
    });
    const processor = new AudioPostProcessor();

    const cnSegment = await processor.processSegment(hotStreamingWav, {
      gainDb: 10.0,
      peakLimitDbtp: -1.0,
      regionCode: "CN-Region",
      contentId: "unit_cn_hot_01",
      unitForTextHash: {
        unitId: "unit_cn_hot_01",
        authorId: "author_cn",
        displayText: "测试正文 🔥 <break/> 内容",
      },
    });

    expect(cnSegment.contentType).toBe("audio/mp4");
    expect(cnSegment.audioBytes).toBe(cnSegment.audioBuffer.byteLength);
    expect(cnSegment.audioBytes).toBeGreaterThan(500);
    expect(cnSegment.audioDurationMs).toBeGreaterThanOrEqual(1_050);
    expect(cnSegment.audioDurationMs).toBeLessThanOrEqual(1_400);
    expect(cnSegment.audioSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(cnSegment.watermarkTag).toBe("pcr_synthetic_v1:CN-Region:unit_cn_hot_01");
    expect(cnSegment.serverTextSha256).toMatch(/^[0-9a-f]{64}$/);

    // Verify real MP4/M4A ftyp header and probe metadata via real ffprobe
    const probe = await readAudioProbeInfo(cnSegment.audioBuffer);
    expect(probe.codecName).toBe("aac");
    expect(probe.channels).toBe(1);
    expect(probe.sampleRateHz).toBe(24_000);
    expect(probe.commentTag).toContain("pcr_synthetic_v1:CN-Region:unit_cn_hot_01");

    // Verify real EBU R128 loudness & true-peak <= -1.0 dBTP via real ffmpeg
    const loudness = await measureAudioLoudness(cnSegment.audioBuffer);
    expect(Number.isFinite(loudness.integratedLufs)).toBe(true);
    expect(loudness.truePeakDbtp).toBeLessThanOrEqual(-1.0);

    // Also verify Global-Region implicit metadata watermark tag
    const intlSegment = await processor.processSegment(hotStreamingWav, {
      gainDb: 4.0,
      peakLimitDbtp: -1.0,
      regionCode: "Global-Region",
      contentId: "unit_intl_01",
    });
    const intlProbe = await readAudioProbeInfo(intlSegment.audioBuffer);
    expect(intlProbe.commentTag).toContain("pcr_synthetic_v1:Global-Region:unit_intl_01");
    const intlLoudness = await measureAudioLoudness(intlSegment.audioBuffer);
    expect(intlLoudness.truePeakDbtp).toBeLessThanOrEqual(-1.0);

    // Verify AbortSignal cancels FFmpeg post-processing cleanly
    const abortCtrl = new AbortController();
    abortCtrl.abort();
    await expect(
      processor.processSegment(hotStreamingWav, {
        gainDb: 0,
        peakLimitDbtp: -1.0,
        regionCode: "CN-Region",
        contentId: "unit_aborted",
        signal: abortCtrl.signal,
      }),
    ).rejects.toThrow("AUDIO_POSTPROC_ABORTED");

    // Hardening: non-finite peakLimitDbtp defaults safely to -1.0 dBTP threshold
    const defaultThreshold = computePreAacLimiterLinearThreshold(-1.0);
    expect(computePreAacLimiterLinearThreshold(Number.NaN)).toBe(defaultThreshold);
    expect(computePreAacLimiterLinearThreshold(Number.POSITIVE_INFINITY)).toBe(defaultThreshold);
    expect(computePreAacLimiterLinearThreshold(Number.NEGATIVE_INFINITY)).toBe(defaultThreshold);

    // Hardening: upstream container metadata tags MUST be stripped (-map_metadata -1) before watermark tags
    const upstreamTagged = await processor.processSegment(cnSegment.audioBuffer, {
      gainDb: 0,
      peakLimitDbtp: -1.0,
      regionCode: "Global-Region",
      contentId: "unit_stripped_meta",
    });
    const strippedProbe = await readAudioProbeInfo(upstreamTagged.audioBuffer);
    expect(strippedProbe.commentTag).toBe("pcr_synthetic_v1:Global-Region:unit_stripped_meta");
    expect(strippedProbe.commentTag).not.toContain("CN-Region");
    expect(strippedProbe.descriptionTag).toContain("Global-Region");
    expect(strippedProbe.rawTags.title).toBeUndefined();
    expect(strippedProbe.rawTags.artist).toBeUndefined();
  });
});
