import CryptoKit
import Foundation
import SharedKit
import XCTest

@testable import PostCommentsReader

final class IntegrityAndAudioMixerTests: XCTestCase {
  func testTamperedTextSha256HaltsSessionAndBlocksDecoding100Percent() async throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_tamper_txt_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }

    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)
    let unit = CanonicalUnit(
      unitId: "u_cmt_sec",
      unitKind: .comment,
      authorId: "uid_1",
      isAnonymous: false,
      parentId: nil,
      rawText: "真实原帖评论绝对不能被篡改"
    )
    let post = CanonicalPost(
      postId: "post_tamper_txt",
      sourceUrl: "https://example.com/1",
      sourceDomain: "example.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [unit]
    )
    try await postStore.savePost(post, nowEpochMs: 1_000_000)

    let validAudioData = PcmAudioCodec.encodePcmFloat32(
      PcmAudioBuffer(
        samples: Array(repeating: 0.1, count: 4800), sampleRateHz: 48_000, channelCount: 1)
    )
    let validAudioSha = sha256Hex(validAudioData)

    let tamperedTextSha = String(repeating: "f", count: 64)
    let ssePayload =
      sseEvent(
        """
        {"event":"session_meta","ephemeral_task_id":"tsk_11112222","detected_source_lang":"zh-CN","effective_target_lang":"zh-CN","need_translation":false,"effective_cache_domain":"PUBLIC","compliance_flags":{"ai_generated_disclosure":true,"deep_synthesis_watermark":false},"override_rejected_reason":null}
        """)
      + sseEvent(
        """
        {"event":"chapter_open","chapter_id":"ch_01","chapter_index":1,"title":"讨论","earcon_cue":"TOPIC_SWITCH"}
        """)
      + sseEvent(
        """
        {"event":"utterance_ready","utterance_seq":1,"utterance_id":"utt_bad_txt","chapter_id":"ch_01","utterance_kind":"SAME_LANG_VERBATIM","unit_id":"u_cmt_sec","text_sha256":"\(tamperedTextSha)","voice_slot":"NETIZEN_SLOT_0","emotion":"NEUTRAL","pause_before_ms":200,"audio_descriptor":{"stream_url":"https://global-edge.reader.internal/audio/1.pcm","duration_ms":100,"audio_sha256":"\(validAudioSha)"}}
        """)

    let renderBackend = InMemoryAudioRenderBackend()
    let audioTransport = MockAudioPayloadTransport(payloadsByUrl: [
      "https://global-edge.reader.internal/audio/1.pcm": .success(validAudioData)
    ])
    let engine = makeTestEngine(
      postStore: postStore,
      keychain: keychain,
      cacheDirectory: dir.appendingPathComponent("audio_cache"),
      streamTransport: MockStreamingTransport(attempts: [
        .stream(chunks: [Data(ssePayload.utf8)], dropAfterLastChunk: false, initialDelayMs: 0)
      ]),
      audioTransport: audioTransport,
      renderBackend: renderBackend
    )

    do {
      try await engine.startPlayback(postId: "post_tamper_txt", preferences: DirectorPreferences())
      XCTFail("Expected integrity halt when text_sha256 mismatches")
    } catch let err as AudioEngineError {
      XCTAssertEqual(err, .integrityViolation(postId: "post_tamper_txt", unitId: "u_cmt_sec"))
    }

    let state = await engine.currentState()
    XCTAssertEqual(state, .haltedIntegrityViolation(postId: "post_tamper_txt", unitId: "u_cmt_sec"))
    let metrics = await engine.metricsSnapshot()
    XCTAssertEqual(metrics.clientSha256VerifyFailTotal, 1)
    let scheduled = await renderBackend.scheduledSpeechBuffers()
    XCTAssertTrue(scheduled.isEmpty)
  }

  func testTamperedAudioSha256HaltsSessionNeverDecodesAndNeverCaches() async throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_tamper_aud_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }

    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)
    let unit = CanonicalUnit(
      unitId: "u_post_1",
      unitKind: .postBody,
      authorId: "op_1",
      isAnonymous: false,
      parentId: nil,
      rawText: "主帖原文完全正确匹配"
    )
    let post = CanonicalPost(
      postId: "post_tamper_aud",
      sourceUrl: "https://example.com/2",
      sourceDomain: "example.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [unit]
    )
    try await postStore.savePost(post, nowEpochMs: 1_000_000)

    let corruptedAudio = PcmAudioCodec.encodePcmFloat32(
      PcmAudioBuffer(
        samples: Array(repeating: 0.2, count: 4800), sampleRateHz: 48_000, channelCount: 1)
    )
    let expectedAudioSha = String(repeating: "c", count: 64)

    let ssePayload =
      sseEvent(
        """
        {"event":"session_meta","ephemeral_task_id":"tsk_33334444","detected_source_lang":"zh-CN","effective_target_lang":"zh-CN","need_translation":false,"effective_cache_domain":"PUBLIC","compliance_flags":{"ai_generated_disclosure":true,"deep_synthesis_watermark":false},"override_rejected_reason":null}
        """)
      + sseEvent(
        """
        {"event":"utterance_ready","utterance_seq":1,"utterance_id":"utt_bad_aud","chapter_id":"ch_01","utterance_kind":"SAME_LANG_VERBATIM","unit_id":"u_post_1","text_sha256":"\(unit.textSha256)","voice_slot":"OP_DEDICATED","emotion":"NEUTRAL","pause_before_ms":200,"audio_descriptor":{"stream_url":"https://global-edge.reader.internal/audio/bad.pcm","duration_ms":100,"audio_sha256":"\(expectedAudioSha)"}}
        """)

    let cacheDir = dir.appendingPathComponent("audio_cache")
    let renderBackend = InMemoryAudioRenderBackend()
    let engine = makeTestEngine(
      postStore: postStore,
      keychain: keychain,
      cacheDirectory: cacheDir,
      streamTransport: MockStreamingTransport(attempts: [
        .stream(chunks: [Data(ssePayload.utf8)], dropAfterLastChunk: false, initialDelayMs: 0)
      ]),
      audioTransport: MockAudioPayloadTransport(payloadsByUrl: [
        "https://global-edge.reader.internal/audio/bad.pcm": .success(corruptedAudio)
      ]),
      renderBackend: renderBackend
    )

    do {
      try await engine.startPlayback(postId: "post_tamper_aud", preferences: DirectorPreferences())
      XCTFail("Expected audio SHA-256 verification failure")
    } catch let err as AudioEngineError {
      XCTAssertEqual(err, .integrityViolation(postId: "post_tamper_aud", unitId: "u_post_1"))
    }

    let haltedState = await engine.currentState()
    XCTAssertEqual(
      haltedState,
      .haltedIntegrityViolation(postId: "post_tamper_aud", unitId: "u_post_1")
    )
    let metrics = await engine.metricsSnapshot()
    XCTAssertEqual(metrics.clientSha256VerifyFailTotal, 1)
    let scheduledSpeech = await renderBackend.scheduledSpeechBuffers()
    XCTAssertTrue(scheduledSpeech.isEmpty)
    let cacheFiles = (try? FileManager.default.contentsOfDirectory(atPath: cacheDir.path)) ?? []
    XCTAssertTrue(cacheFiles.isEmpty)
  }

  func testEncryptedAudioLruCacheZeroCostReplayAndFileProtection() async throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_lru_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }

    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)
    let cacheDir = dir.appendingPathComponent("audio_cache")
    let cache = try EncryptedAudioCacheStore(
      cacheDirectory: cacheDir,
      keychain: keychain,
      postStore: postStore,
      maxCacheBytes: 100
    )

    let resourceValues = try cacheDir.resourceValues(forKeys: [.isExcludedFromBackupKey])
    XCTAssertEqual(resourceValues.isExcludedFromBackup, true)

    let payload1 = Data(repeating: 0x11, count: 60)
    let sha1 = sha256Hex(payload1)
    let payload2 = Data(repeating: 0x22, count: 60)
    let sha2 = sha256Hex(payload2)

    try await cache.storeVerifiedSegment(
      segmentId: "seg_1",
      postId: "p1",
      data: payload1,
      audioSha256: sha1,
      nowEpochMs: 100
    )
    try await cache.storeVerifiedSegment(
      segmentId: "seg_2",
      postId: "p1",
      data: payload2,
      audioSha256: sha2,
      nowEpochMs: 200
    )

    // Total 120 bytes > 100 bytes cap => seg_1 evicted, seg_2 preserved
    let hit1 = try await cache.loadVerifiedSegment(
      segmentId: "seg_1", postId: "p1", expectedSha256: sha1, nowEpochMs: 300)
    let hit2 = try await cache.loadVerifiedSegment(
      segmentId: "seg_2", postId: "p1", expectedSha256: sha2, nowEpochMs: 300)
    XCTAssertNil(hit1)
    XCTAssertEqual(hit2, payload2)
  }

  func testSinglePassAgcTruePeakLimiterSilenceFramesAndHedgedTakeover() async throws {
    // 1. Test Single-Pass AGC toward -16.0 LUFS + -1.0 dBTP true peak limiter
    let sampleRateHz = 48_000
    let twoSecSamples = (0..<(sampleRateHz * 2)).map { idx -> Float in
      0.85 * sin(2.0 * .pi * 1000.0 * Float(idx) / Float(sampleRateHz))
    }
    let quietSamples = (0..<(sampleRateHz * 2)).map { idx -> Float in
      0.02 * sin(2.0 * .pi * 1000.0 * Float(idx) / Float(sampleRateHz))
    }

    let mixer = AudioMixerPipeline(
      renderBackend: InMemoryAudioRenderBackend(),
      audioTransport: MockAudioPayloadTransport(payloadsByUrl: [:]),
      clock: SimulatedAudioClock(initialEpochMs: 10_000),
      config: AudioRuntimeConfig()
    )

    let hotResult = await mixer.processNativeTrackChunk(
      PcmAudioBuffer(samples: twoSecSamples, sampleRateHz: sampleRateHz, channelCount: 1)
    )
    let quietResult = await mixer.processNativeTrackChunk(
      PcmAudioBuffer(samples: quietSamples, sampleRateHz: sampleRateHz, channelCount: 1)
    )

    let hotMeter = AudioLoudnessMeter.measure(buffer: hotResult)
    let quietMeter = AudioLoudnessMeter.measure(buffer: quietResult)

    // Steady-state tail in second half should converge near -16 LUFS and never exceed -1.0 dBTP
    let hotTail = PcmAudioBuffer(
      samples: Array(hotResult.samples.suffix(sampleRateHz)),
      sampleRateHz: sampleRateHz,
      channelCount: 1
    )
    let quietTail = PcmAudioBuffer(
      samples: Array(quietResult.samples.suffix(sampleRateHz)),
      sampleRateHz: sampleRateHz,
      channelCount: 1
    )
    XCTAssertEqual(AudioLoudnessMeter.measure(buffer: hotTail).integratedLufs, -16.0, accuracy: 1.5)
    XCTAssertEqual(
      AudioLoudnessMeter.measure(buffer: quietTail).integratedLufs, -16.0, accuracy: 1.5)
    XCTAssertLessThanOrEqual(hotMeter.truePeakDbtp, -1.0 + 0.01)
    XCTAssertLessThanOrEqual(quietMeter.truePeakDbtp, -1.0 + 0.01)

    // 2. Exact silence frame counts for 200 / 350 / 550 ms
    let f200 = SilenceFrameGenerator.generate(
      pauseBeforeMs: 200, sampleRateHz: 48_000, channelCount: 1)
    let f350 = SilenceFrameGenerator.generate(
      pauseBeforeMs: 350, sampleRateHz: 48_000, channelCount: 1)
    let f550 = SilenceFrameGenerator.generate(
      pauseBeforeMs: 550, sampleRateHz: 48_000, channelCount: 1)
    XCTAssertEqual(f200.samples.count, 9_600)
    XCTAssertEqual(f350.samples.count, 16_800)
    XCTAssertEqual(f550.samples.count, 26_400)
    XCTAssertTrue(f550.samples.allSatisfy { $0 == 0.0 })

    // 3. Hedged <=50ms failover switch & 10.0s preload sliding window
    let backupAudio = PcmAudioCodec.encodePcmFloat32(
      PcmAudioBuffer(
        samples: Array(repeating: 0.05, count: 48_000 * 6), sampleRateHz: 48_000, channelCount: 1)
    )
    let backupSha = sha256Hex(backupAudio)
    let hedgeTransport = MockAudioPayloadTransport(payloadsByUrl: [
      "https://primary.internal/fail.pcm": .failure(delayMs: 1200),
      "https://backup.internal/ok.pcm": .delayedSuccess(data: backupAudio, delayMs: 20),
    ])
    let hedgeClock = SimulatedAudioClock(initialEpochMs: 50_000)
    let hedgeMixer = AudioMixerPipeline(
      renderBackend: InMemoryAudioRenderBackend(),
      audioTransport: hedgeTransport,
      clock: hedgeClock,
      config: AudioRuntimeConfig(tHedgeMs: 650, tTtsTimeoutMs: 1000, audioPreloadBufferSec: 10.0)
    )

    let fetched = try await hedgeMixer.fetchAudioWithHedgedBackup(
      primaryUrl: "https://primary.internal/fail.pcm",
      hedgedBackupUrl: "https://backup.internal/ok.pcm",
      expectedAudioSha256: backupSha
    )
    XCTAssertTrue(fetched.usedHedgedSecondary)
    XCTAssertLessThanOrEqual(fetched.switchDurationMs, 50.0)
    XCTAssertEqual(fetched.data, backupAudio)

    // Preload window checks
    await hedgeMixer.enqueuePreloadDuration(durationMs: 6_000)
    let needMoreAt6s = await hedgeMixer.shouldPreloadNextSegment()
    XCTAssertTrue(needMoreAt6s)
    await hedgeMixer.enqueuePreloadDuration(durationMs: 5_000)
    let needMoreAt11s = await hedgeMixer.shouldPreloadNextSegment()
    XCTAssertFalse(needMoreAt11s)
  }
}

private func sseEvent(_ json: String) -> String {
  "data: \(json.trimmingCharacters(in: .whitespacesAndNewlines))\n\n"
}

private func sha256Hex(_ data: Data) -> String {
  SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}
