import CryptoKit
import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

@MainActor
struct PlaybackPositionPersistenceTests {
  @Test
  func
    `PlaybackEngine saves local position on pause, restores after restart, and clears on finish`()
    async throws
  {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_pos_engine_\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(
      rootDirectory: dir.appendingPathComponent("posts", isDirectory: true), keychain: keychain)
    let unit1 = CanonicalUnit(
      unitId: "u_p1", unitKind: .postBody, authorId: "op", isAnonymous: false, parentId: nil,
      rawText: "第一段用于测试本地播放位置持久化与断点续播的正文内容。")
    let unit2 = CanonicalUnit(
      unitId: "u_p2", unitKind: .comment, authorId: "c1", isAnonymous: false, parentId: "u_p1",
      rawText: "第二段评论内容用于延长总时长以覆盖断点续播位置。")
    let post = CanonicalPost(
      postId: "post_resume_1",
      sourceUrl: "https://example.com/resume",
      sourceDomain: "example.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [unit1, unit2]
    )
    try await postStore.savePost(post, nowEpochMs: 1_763_600_000_000)

    let pcm = PcmAudioCodec.encodePcmFloat32(
      PcmAudioBuffer(
        samples: Array(repeating: 0.05, count: 48_000 * 3), sampleRateHz: 48_000, channelCount: 1))
    let audioSha = SHA256.hash(data: pcm).map { String(format: "%02x", $0) }.joined()
    let audioUrl = "https://global-edge.reader.internal/resume.pcm"
    let sse =
      "data: {\"event\":\"session_meta\",\"ephemeral_task_id\":\"tsk_res_1\",\"detected_source_lang\":\"zh-CN\",\"effective_target_lang\":\"zh-CN\",\"need_translation\":false,\"effective_cache_domain\":\"PUBLIC\",\"compliance_flags\":{\"ai_generated_disclosure\":true,\"deep_synthesis_watermark\":false},\"override_rejected_reason\":null}\n\n"
      + "data: {\"event\":\"utterance_ready\",\"utterance_seq\":1,\"utterance_id\":\"utt_res_1\",\"chapter_id\":\"ch_01\",\"utterance_kind\":\"SAME_LANG_VERBATIM\",\"unit_id\":\"u_p1\",\"text_sha256\":\"\(unit1.textSha256)\",\"voice_slot\":\"OP_DEDICATED\",\"emotion\":\"NEUTRAL\",\"pause_before_ms\":0,\"audio_descriptor\":{\"stream_url\":\"\(audioUrl)\",\"duration_ms\":3000,\"audio_sha256\":\"\(audioSha)\"}}\n\n"
      + "data: {\"event\":\"utterance_ready\",\"utterance_seq\":2,\"utterance_id\":\"utt_res_2\",\"chapter_id\":\"ch_01\",\"utterance_kind\":\"SAME_LANG_VERBATIM\",\"unit_id\":\"u_p2\",\"text_sha256\":\"\(unit2.textSha256)\",\"voice_slot\":\"COMMENTER_1\",\"emotion\":\"NEUTRAL\",\"pause_before_ms\":0,\"audio_descriptor\":{\"stream_url\":\"\(audioUrl)\",\"duration_ms\":3000,\"audio_sha256\":\"\(audioSha)\"}}\n\n"

    let stateDir = dir.appendingPathComponent("user_state", isDirectory: true)
    let store1 = try EncryptedLocalUserStateStore(directory: stateDir, keychain: keychain)
    await store1.activateAccount(accountId: "acc_resume")

    let backend1 = InMemoryAudioRenderBackend()
    let engine1 = try makeEngine(
      postStore: postStore, keychain: keychain, cacheDir: dir.appendingPathComponent("audio_cache"),
      backend: backend1, sse: sse, audioUrl: audioUrl, pcm: pcm, positionStore: store1)

    try await engine1.startPlayback(postId: "post_resume_1", preferences: DirectorPreferences())
    await backend1.advancePlayheadForTesting(byMilliseconds: 2_500)
    await engine1.pausePlayback()

    let savedBeforeRestart = await store1.loadPosition(postId: "post_resume_1")
    #expect(savedBeforeRestart?.positionMs == 2_500)

    // Cold restart: fresh state store & fresh PlaybackEngine resume at 2_500 ms automatically.
    let store2 = try EncryptedLocalUserStateStore(directory: stateDir, keychain: keychain)
    await store2.activateAccount(accountId: "acc_resume")
    let backend2 = InMemoryAudioRenderBackend()
    let engine2 = try makeEngine(
      postStore: postStore, keychain: keychain, cacheDir: dir.appendingPathComponent("audio_cache"),
      backend: backend2, sse: sse, audioUrl: audioUrl, pcm: pcm, positionStore: store2)

    try await engine2.startPlayback(postId: "post_resume_1", preferences: DirectorPreferences())
    let resumedMs = await engine2.currentElapsedMs()
    #expect(resumedMs == 2_500)

    // Reaching end of track clears saved position so next replay starts from 0.
    await backend2.advancePlayheadForTesting(byMilliseconds: 4_000)
    _ = await engine2.currentState()
    #expect(await store2.loadPosition(postId: "post_resume_1") == nil)
  }

  private func makeEngine(
    postStore: EncryptedPostStore,
    keychain: InMemoryKeychainVault,
    cacheDir: URL,
    backend: InMemoryAudioRenderBackend,
    sse: String,
    audioUrl: String,
    pcm: Data,
    positionStore: EncryptedLocalUserStateStore
  ) throws -> PlaybackEngine {
    let audioCache = try EncryptedAudioCacheStore(
      cacheDirectory: cacheDir, keychain: keychain, postStore: postStore)
    let streamTransport = MockStreamingTransport(attempts: [
      .stream(chunks: [Data(sse.utf8)], dropAfterLastChunk: false, initialDelayMs: 0)
    ])
    let audioTransport = MockAudioPayloadTransport(payloadsByUrl: [audioUrl: .success(pcm)])
    let signer = RequestHmacSigner(
      signingKeyProvider: TestPosSigningKeyProvider(),
      accessTokenProvider: TestPosTokenProvider()
    )
    let sseClient = SseStreamingOrchestrationClient(
      router: RegionalEndpointRouter(homeRegion: .globalRegion),
      signer: signer,
      transport: streamTransport,
      postStore: postStore
    )
    let gate = IntegrityAssertionGate(postStore: postStore, audioCache: audioCache)
    let mixer = AudioMixerPipeline(renderBackend: backend, audioTransport: audioTransport)
    let localReading = LocalReadingCoordinator(
      postStore: postStore,
      integrityGate: gate,
      speechSynthesizer: SystemLocalSpeechSynthesizer(),
      textTranslator: SystemLocalTextTranslator()
    )
    return PlaybackEngine(
      postStore: postStore,
      sseClient: sseClient,
      integrityGate: gate,
      audioCache: audioCache,
      mixer: mixer,
      localReading: localReading,
      privacyGuard: LockScreenPrivacyGuard(publisher: NoOpNowPlayingPublisher()),
      positionStore: positionStore
    )
  }
}

private struct NoOpNowPlayingPublisher: NowPlayingInfoPublishing {
  func publish(_ metadata: NowPlayingMetadata) async { _ = metadata }
}

private struct TestPosSigningKeyProvider: HmacSigningKeyProviding {
  func currentSigningKeyData() async -> Data { Data("test_hmac_key".utf8) }
}

private struct TestPosTokenProvider: AccessTokenProviding {
  func currentAccessToken() async -> String { "test_token" }
}
