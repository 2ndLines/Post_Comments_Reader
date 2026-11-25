import CryptoKit
import Foundation
import SharedKit
import XCTest

@testable import PostCommentsReader

final class AudioEngineEdgeCaseTests: XCTestCase {
  func testRuntimeConfigParsesContractJsonValuesAccurately() throws {
    let sampleJson = """
      {
        "selection": { "n_brief": 3, "n_min": 8, "n_max": 12, "n_deep": 20 },
        "ingestion": { "n_pre_posts": 3, "c_batch_comments": 70, "n_redir_max": 3, "b_max_bytes": 5242880, "tau_lineage": 0.85, "ext_grab_timeout_ms": 2500 },
        "reranker": { "w_u": 0.35, "w_d": 0.35, "w_s": 0.20, "w_t": 0.10, "l_sat": 60, "theta_brief": 0.45, "theta_junk": 0.15, "beta_op": 1.5, "beta_warn": 1.35, "t_half_hours": 72.0 },
        "synthesis": { "k_voice": 4, "eta_pub_target_pct": 50.0, "t_hedge_ms": 650, "t_tts_timeout_ms": 1000, "t_utt_max_sec": 45, "t_sil_max_ms": 1200, "t_priv_ttl_min": 30, "target_loudness_lufs": -16.0, "max_true_peak_dbtp": -1.0, "pause_turn_ms": 200, "pause_topic_ms": 350, "pause_narrative_ms": 550 },
        "client_limits": { "ext_ram_max_bytes": 15728640, "bg_ram_max_bytes": 83886080, "audio_lru_max_bytes": 104857600, "db_hwm_bytes": 251658240, "disk_total_max_bytes": 419430400, "unbookmarked_retention_days": 30, "audio_preload_buffer_sec": 10.0, "prev_guard_sec": 3.0, "rewind_step_sec": 15.0 },
        "commercial": { "q_free_standard_sec": 1800, "q_plus_standard_sec": 36000, "q_pro_standard_sec": 144000, "p_plus_usd": 4.99, "p_pro_usd": 14.99, "r_daily_fup": 60 }
      }
      """
    let config = try AudioRuntimeConfig.loadFromContractJson(Data(sampleJson.utf8))
    XCTAssertEqual(config.nBrief, 3)
    XCTAssertEqual(config.tHedgeMs, 650)
    XCTAssertEqual(config.tTtsTimeoutMs, 1000)
    XCTAssertEqual(config.targetLoudnessLufs, -16.0)
    XCTAssertEqual(config.maxTruePeakDbtp, -1.0)
    XCTAssertEqual(config.pauseTurnMs, 200)
    XCTAssertEqual(config.pauseTopicMs, 350)
    XCTAssertEqual(config.pauseNarrativeMs, 550)
    XCTAssertEqual(config.audioLruMaxBytes, 104_857_600)
    XCTAssertEqual(config.audioPreloadBufferSec, 10.0)
    XCTAssertEqual(config.prevGuardSec, 3.0)
    XCTAssertEqual(config.rewindStepSec, 15.0)
  }

  func testLocalCacheHitReplaysWithoutNetworkDownloadAndSlidingPreloadWindowResumes()
    async throws
  {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_replay_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }

    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)
    let unit = CanonicalUnit(
      unitId: "u_rep", unitKind: .postBody, authorId: "op", isAnonymous: false, parentId: nil,
      rawText: "支持零成本本地复听的完整文本"
    )
    let post = CanonicalPost(
      postId: "post_replay",
      sourceUrl: "https://example.com/rep",
      sourceDomain: "example.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [unit]
    )
    try await postStore.savePost(post, nowEpochMs: 1_763_600_000_000)

    let pcm = PcmAudioCodec.encodePcmFloat32(
      PcmAudioBuffer(
        samples: Array(repeating: 0.05, count: 48_000), sampleRateHz: 48_000, channelCount: 1)
    )
    let audioSha = SHA256.hash(data: pcm).map { String(format: "%02x", $0) }.joined()
    let audioUrl = "https://global-edge.reader.internal/rep.pcm"
    let sse =
      "data: {\"event\":\"session_meta\",\"ephemeral_task_id\":\"tsk_rep_1\",\"detected_source_lang\":\"zh-CN\",\"effective_target_lang\":\"zh-CN\",\"need_translation\":false,\"effective_cache_domain\":\"PUBLIC\",\"compliance_flags\":{\"ai_generated_disclosure\":true,\"deep_synthesis_watermark\":false},\"override_rejected_reason\":null}\n\n"
      + "data: {\"event\":\"utterance_ready\",\"utterance_seq\":1,\"utterance_id\":\"utt_rep_1\",\"chapter_id\":\"ch_01\",\"utterance_kind\":\"SAME_LANG_VERBATIM\",\"unit_id\":\"u_rep\",\"text_sha256\":\"\(unit.textSha256)\",\"voice_slot\":\"OP_DEDICATED\",\"emotion\":\"NEUTRAL\",\"pause_before_ms\":200,\"audio_descriptor\":{\"stream_url\":\"\(audioUrl)\",\"duration_ms\":12000,\"audio_sha256\":\"\(audioSha)\"}}\n\n"

    let audioTransport = MockAudioPayloadTransport(payloadsByUrl: [audioUrl: .success(pcm)])
    let streamTransport = MockStreamingTransport(attempts: [
      .stream(chunks: [Data(sse.utf8)], dropAfterLastChunk: false, initialDelayMs: 0),
      .stream(chunks: [Data(sse.utf8)], dropAfterLastChunk: false, initialDelayMs: 0),
    ])

    let engine = makeTestEngine(
      postStore: postStore,
      keychain: keychain,
      cacheDirectory: dir.appendingPathComponent("audio_cache"),
      streamTransport: streamTransport,
      audioTransport: audioTransport
    )

    try await engine.startPlayback(postId: "post_replay", preferences: DirectorPreferences())
    let countAfterFirst = await audioTransport.requestCountByUrl[audioUrl]
    XCTAssertEqual(countAfterFirst, 1)

    // Second playback hits local encrypted cache -> ZERO additional audio network fetches
    try await engine.startPlayback(postId: "post_replay", preferences: DirectorPreferences())
    let countAfterSecond = await audioTransport.requestCountByUrl[audioUrl]
    XCTAssertEqual(countAfterSecond, 1)

    // Preload window test via AudioMixerPipeline
    let mixer = AudioMixerPipeline(
      renderBackend: InMemoryAudioRenderBackend(),
      audioTransport: audioTransport,
      config: AudioRuntimeConfig(audioPreloadBufferSec: 10.0)
    )
    await mixer.enqueuePreloadDuration(durationMs: 11_000)
    let fullBeforeDrain = await mixer.shouldPreloadNextSegment()
    XCTAssertFalse(fullBeforeDrain)
    await mixer.consumePlayedDuration(durationMs: 4_000)
    let needMoreAfterDrain = await mixer.shouldPreloadNextSegment()
    XCTAssertTrue(needMoreAfterDrain)
  }

  func testHttpQuotaTierFupErrorsPropagateAndDoNotBypassViaOfflineFallback() async throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_http_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }

    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)
    let unit = CanonicalUnit(
      unitId: "u_q", unitKind: .postBody, authorId: "op", isAnonymous: false, parentId: nil,
      rawText: "配额与权限检验测试文本"
    )
    let post = CanonicalPost(
      postId: "post_quota",
      sourceUrl: "https://example.com/q",
      sourceDomain: "example.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [unit]
    )
    try await postStore.savePost(post, nowEpochMs: 1_763_600_000_000)

    let cases: [(Int, AudioEngineError)] = [
      (402, .quotaExhaustedUpgradeRequired),
      (403, .tierUpgradeRequired),
      (429, .dailyFupExceeded),
    ]
    for (statusCode, expectedError) in cases {
      let engine = makeTestEngine(
        postStore: postStore,
        keychain: keychain,
        cacheDirectory: dir.appendingPathComponent("cache_\(statusCode)"),
        streamTransport: MockStreamingTransport(attempts: [
          .httpError(statusCode: statusCode, jsonBody: "{}")
        ]),
        audioTransport: MockAudioPayloadTransport(payloadsByUrl: [:])
      )
      do {
        try await engine.startPlayback(postId: "post_quota", preferences: DirectorPreferences())
        XCTFail("Expected HTTP \(statusCode) error propagation")
      } catch let err as AudioEngineError {
        XCTAssertEqual(err, expectedError)
      }
    }
  }

  func testOfflinePositiveUpvotesSortedDescendingForeignTranslationAndServerCircuitFallback()
    async throws
  {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_upv_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }

    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)

    let foreignPost = CanonicalPost(
      postId: "post_en_with_pack",
      sourceUrl: "https://example.com/en",
      sourceDomain: "example.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "en-US",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [
        CanonicalUnit(
          unitId: "u_main_en", unitKind: .postBody, authorId: "op", isAnonymous: false,
          parentId: nil, upvotes: 10, rawText: "Main English post content for offline translation."
        ),
        CanonicalUnit(
          unitId: "u_low", unitKind: .comment, authorId: "c1", isAnonymous: false, parentId: nil,
          upvotes: 5, rawText: "Low upvote valid comment text."
        ),
        CanonicalUnit(
          unitId: "u_junk", unitKind: .comment, authorId: "c2", isAnonymous: false, parentId: nil,
          upvotes: 999, rawText: "ok"
        ),
        CanonicalUnit(
          unitId: "u_top1", unitKind: .comment, authorId: "c3", isAnonymous: false, parentId: nil,
          upvotes: 500, rawText: "Highest upvote valid engineering feedback."
        ),
        CanonicalUnit(
          unitId: "u_top2", unitKind: .comment, authorId: "c4", isAnonymous: false, parentId: nil,
          upvotes: 300, rawText: "Second highest valid comparison review."
        ),
        CanonicalUnit(
          unitId: "u_top3", unitKind: .comment, authorId: "c5", isAnonymous: false, parentId: nil,
          upvotes: 100, rawText: "Third highest detailed benchmark note."
        ),
      ]
    )
    try await postStore.savePost(foreignPost, nowEpochMs: 1_763_600_000_000)

    let offlineSynth = MockLocalSpeechSynthesizer()
    let offlineTranslator = MockLocalTextTranslator(supportedPairs: ["en-US->zh-CN"])
    let renderBackend = InMemoryAudioRenderBackend()
    let engine = makeTestEngine(
      postStore: postStore,
      keychain: keychain,
      cacheDirectory: dir.appendingPathComponent("cache"),
      streamTransport: MockStreamingTransport(attempts: [
        .httpError(statusCode: 503, jsonBody: "{\"error\":\"unavailable\"}")
      ]),
      audioTransport: MockAudioPayloadTransport(payloadsByUrl: [:]),
      renderBackend: renderBackend,
      localSynthesizer: offlineSynth,
      localTranslator: offlineTranslator
    )

    try await engine.startPlayback(postId: "post_en_with_pack", preferences: DirectorPreferences())
    let readingState = await engine.currentState()
    XCTAssertEqual(
      readingState,
      .playingLocalOfflineFallback(postId: "post_en_with_pack", reason: .serverAllRoutesUnavailable)
    )
    await renderBackend.advancePlayheadForTesting(byMilliseconds: 30_000)
    guard case .paused(let pausedPost, _, _) = await engine.currentState() else {
      return XCTFail("expected paused at the end of the local reading")
    }
    XCTAssertEqual(pausedPost, "post_en_with_pack")

    let spoken = await offlineSynth.recordedUtterances.map(\.text)
    XCTAssertEqual(
      spoken,
      [
        "[离线译文:zh-CN] Main English post content for offline translation.",
        "[离线译文:zh-CN] Highest upvote valid engineering feedback.",
        "[离线译文:zh-CN] Second highest valid comparison review.",
        "[离线译文:zh-CN] Third highest detailed benchmark note.",
      ]
    )
  }

  func testMultiChapterOpenEmitsEarconPerUniqueChapterIdAndDeduplicatesRepeats() async throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_ch_earcon_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }

    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)
    let unit1 = CanonicalUnit(
      unitId: "u_m", unitKind: .postBody, authorId: "op", isAnonymous: false, parentId: nil,
      rawText: "主帖正文"
    )
    let post = CanonicalPost(
      postId: "post_multichap",
      sourceUrl: "https://example.com/mc",
      sourceDomain: "example.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [unit1]
    )
    try await postStore.savePost(post, nowEpochMs: 1_763_600_000_000)

    let events =
      "data: {\"event\":\"session_meta\",\"ephemeral_task_id\":\"tsk_mc_1\",\"detected_source_lang\":\"zh-CN\",\"effective_target_lang\":\"zh-CN\",\"need_translation\":false,\"effective_cache_domain\":\"PUBLIC\",\"compliance_flags\":{\"ai_generated_disclosure\":true,\"deep_synthesis_watermark\":false},\"override_rejected_reason\":null}\n\n"
      + "data: {\"event\":\"chapter_open\",\"chapter_id\":\"ch_01\",\"chapter_index\":0,\"title\":\"主楼\",\"earcon_cue\":\"MAIN_POST_OPEN\"}\n\n"
      + "data: {\"event\":\"chapter_open\",\"chapter_id\":\"ch_02\",\"chapter_index\":1,\"title\":\"焦点一\",\"earcon_cue\":\"TOPIC_SWITCH\"}\n\n"
      + "data: {\"event\":\"chapter_open\",\"chapter_id\":\"ch_02\",\"chapter_index\":1,\"title\":\"焦点一\",\"earcon_cue\":\"TOPIC_SWITCH\"}\n\n"
      + "data: {\"event\":\"chapter_open\",\"chapter_id\":\"ch_03\",\"chapter_index\":2,\"title\":\"深挖\",\"earcon_cue\":\"DEPTH_SHIFT\"}\n\n"

    let renderBackend = InMemoryAudioRenderBackend()
    let engine = makeTestEngine(
      postStore: postStore,
      keychain: keychain,
      cacheDirectory: dir.appendingPathComponent("cache"),
      streamTransport: MockStreamingTransport(attempts: [
        .stream(chunks: [Data(events.utf8)], dropAfterLastChunk: false, initialDelayMs: 0)
      ]),
      audioTransport: MockAudioPayloadTransport(payloadsByUrl: [:]),
      renderBackend: renderBackend
    )

    try await engine.startPlayback(postId: "post_multichap", preferences: DirectorPreferences())
    // Cues are rendered onto the track at each unique chapter start, never played on arrival.
    let cues = await renderBackend.scheduledCueLeadIns()
    XCTAssertEqual(cues, [.topicSwitch, .topicSwitch, .topicSwitch])
    let playedOnArrival = await renderBackend.playedEarcons()
    XCTAssertTrue(playedOnArrival.isEmpty)
  }

  func testOfflineSkipsNilDetectedSourceLangAndHandlesImageOnlyInForeignPost() async throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_nil_img_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }

    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)

    let nilLangPost = CanonicalPost(
      postId: "post_nil_lang",
      sourceUrl: "https://example.com/nil",
      sourceDomain: "example.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: nil,
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [
        CanonicalUnit(
          unitId: "u_nil", unitKind: .postBody, authorId: "op", isAnonymous: false,
          parentId: nil, rawText: "Unclassified unknown text."
        )
      ]
    )
    let foreignImagePost = CanonicalPost(
      postId: "post_en_with_img",
      sourceUrl: "https://example.com/en_img",
      sourceDomain: "example.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "en-US",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [
        CanonicalUnit(
          unitId: "u_en_body", unitKind: .postBody, authorId: "op", isAnonymous: false,
          parentId: nil, rawText: "Main English post body."
        ),
        CanonicalUnit(
          unitId: "u_en_img", unitKind: .comment, authorId: "c1", isAnonymous: false,
          parentId: nil, mediaOnlyType: .image, upvotes: 50, rawText: ""
        ),
      ]
    )
    try await postStore.savePost(nilLangPost, nowEpochMs: 1_763_600_000_000)
    try await postStore.savePost(foreignImagePost, nowEpochMs: 1_763_600_000_000)

    let offlineSynth = MockLocalSpeechSynthesizer()
    let offlineTranslator = MockLocalTextTranslator(supportedPairs: ["en-US->zh-CN"])
    let renderBackend = InMemoryAudioRenderBackend()
    let engine = makeTestEngine(
      postStore: postStore,
      keychain: keychain,
      cacheDirectory: dir.appendingPathComponent("cache"),
      streamTransport: MockStreamingTransport(attempts: []),
      audioTransport: MockAudioPayloadTransport(payloadsByUrl: [:]),
      renderBackend: renderBackend,
      networkMonitor: FixedNetworkStatusMonitor(connected: false),
      localSynthesizer: offlineSynth,
      localTranslator: offlineTranslator
    )
    await engine.enqueueLocalCandidatePosts(["post_nil_lang", "post_en_with_img"])

    try await engine.startPlayback(postId: "post_nil_lang", preferences: DirectorPreferences())

    let translatedInputs = await offlineTranslator.translatedInputs
    XCTAssertEqual(translatedInputs, ["Main English post body."])
    XCTAssertFalse(translatedInputs.contains(""))

    let spokenTexts = await offlineSynth.recordedUtterances.map(\.text)
    XCTAssertEqual(
      spokenTexts,
      [
        "当前帖为未译外语内容且离线翻译不可用，已自动跳过。",
        "[离线译文:zh-CN] Main English post body.",
        "该条内容包含图片，可在原文视图查阅。",
      ]
    )
    await renderBackend.advancePlayheadForTesting(byMilliseconds: 30_000)
    guard case .paused(let pausedPost, _, _) = await engine.currentState() else {
      return XCTFail("expected paused at the end of the local reading")
    }
    XCTAssertEqual(pausedPost, "post_en_with_img")
  }
}
