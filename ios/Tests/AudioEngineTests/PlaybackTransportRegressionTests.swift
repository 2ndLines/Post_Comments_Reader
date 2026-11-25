import CryptoKit
import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

/// Engine-level regressions for "tap play and nothing plays / pause does not pause / progress moves
/// without sound". The in-memory backend's playhead only moves while audio is audible, so any
/// engine-side clock that runs on its own makes these tests fail.
struct PlaybackTransportRegressionTests {
  private struct Fixture {
    let engine: PlaybackEngine
    let backend: InMemoryAudioRenderBackend
    let publisher: SpyNowPlayingPublisher
    let directory: URL
  }

  /// One stream connection: the two-chapter fixture events, or a scripted attempt.
  private enum FixtureStream {
    case fixtureEvents
    case attempt(MockStreamAttempt)
  }

  private static let clipUrl1 = "https://global-edge.reader.internal/t1.pcm"
  private static let clipUrl2 = "https://global-edge.reader.internal/t2.pcm"

  /// Two chapters, each one 1 s clip after a 200 ms pause: track 0-1200 (ch_01), 1200-2400 (ch_02).
  private static func makeFixture(
    secondClipDelayMs: Int = 0,
    streams: [FixtureStream] = [.fixtureEvents],
    isConnected: Bool = true,
    synthesizer: any LocalSpeechSynthesizing = MockLocalSpeechSynthesizer()
  ) async throws -> Fixture {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_transport_\(UUID().uuidString)")
    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)
    let unit1 = CanonicalUnit(
      unitId: "u_1", unitKind: .postBody, authorId: "op", isAnonymous: false, parentId: nil,
      rawText: "第一章主帖正文内容足够长。")
    let unit2 = CanonicalUnit(
      unitId: "u_2", unitKind: .comment, authorId: "c1", isAnonymous: false, parentId: nil,
      rawText: "第二章评论内容同样足够长。")
    let post = CanonicalPost(
      postId: "post_t", sourceUrl: "https://example.com/t", sourceDomain: "example.com",
      clientCacheDomain: .publicDomain, detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [unit1, unit2])
    try await postStore.savePost(post, nowEpochMs: 1_763_600_000_000)

    let pcm = PcmAudioCodec.encodePcmFloat32(
      PcmAudioBuffer(
        samples: Array(repeating: 0.05, count: 48_000), sampleRateHz: 48_000, channelCount: 1))
    let sha = SHA256.hash(data: pcm).map { String(format: "%02x", $0) }.joined()
    func utterance(_ seq: Int, chapter: String, unit: CanonicalUnit, url: String) -> String {
      "data: {\"event\":\"utterance_ready\",\"utterance_seq\":\(seq),\"utterance_id\":\"utt_\(seq)\",\"chapter_id\":\"\(chapter)\",\"utterance_kind\":\"SAME_LANG_VERBATIM\",\"unit_id\":\"\(unit.unitId)\",\"text_sha256\":\"\(unit.textSha256)\",\"voice_slot\":\"OP_DEDICATED\",\"emotion\":\"NEUTRAL\",\"pause_before_ms\":200,\"audio_descriptor\":{\"stream_url\":\"\(url)\",\"duration_ms\":20000,\"audio_sha256\":\"\(sha)\"}}\n\n"
    }
    let events =
      "data: {\"event\":\"chapter_open\",\"chapter_id\":\"ch_01\",\"chapter_index\":0,\"title\":\"主贴\",\"earcon_cue\":\"TOPIC_SWITCH\"}\n\n"
      + utterance(1, chapter: "ch_01", unit: unit1, url: clipUrl1)
      + "data: {\"event\":\"chapter_open\",\"chapter_id\":\"ch_02\",\"chapter_index\":1,\"title\":\"评论\",\"earcon_cue\":\"TOPIC_SWITCH\"}\n\n"
      + utterance(2, chapter: "ch_02", unit: unit2, url: clipUrl2)
    let success = MockStreamAttempt.stream(
      chunks: [Data(events.utf8)], dropAfterLastChunk: false, initialDelayMs: 0)
    let attempts = streams.map { stream -> MockStreamAttempt in
      switch stream {
      case .fixtureEvents: return success
      case .attempt(let attempt): return attempt
      }
    }
    let backend = InMemoryAudioRenderBackend()
    let publisher = SpyNowPlayingPublisher()
    let engine = makeTestEngine(
      postStore: postStore, keychain: keychain, cacheDirectory: dir.appendingPathComponent("c"),
      streamTransport: MockStreamingTransport(attempts: attempts),
      audioTransport: MockAudioPayloadTransport(payloadsByUrl: [
        clipUrl1: .success(pcm),
        clipUrl2: .delayedSuccess(data: pcm, delayMs: secondClipDelayMs),
      ]),
      renderBackend: backend,
      networkMonitor: FixedNetworkStatusMonitor(connected: isConnected),
      localSynthesizer: synthesizer,
      nowPlayingPublisher: publisher)
    return Fixture(engine: engine, backend: backend, publisher: publisher, directory: dir)
  }

  private static func waitUntilScheduled(_ backend: InMemoryAudioRenderBackend, atLeastMs: Int)
    async -> Bool
  {
    for _ in 0..<1_000 {
      if await backend.transportSnapshot().scheduledEndMs >= atLeastMs { return true }
      try? await Task.sleep(nanoseconds: 10_000_000)
    }
    return false
  }

  @Test
  func pauseHoldsWhileLaterUtterancesArriveAndProgressFreezes() async throws {
    let fixture = try await Self.makeFixture(secondClipDelayMs: 300)
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    let engine = fixture.engine
    let streaming = Task { try await engine.startPlayback(postId: "post_t", preferences: .init()) }
    let firstClipScheduled = await Self.waitUntilScheduled(fixture.backend, atLeastMs: 1_200)
    try #require(firstClipScheduled)
    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 500)
    await engine.pausePlayback()
    _ = try await streaming.value  // utt_2 lands while paused

    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 5_000)
    #expect(await engine.currentElapsedMs() == 500)
    #expect(
      await engine.currentState() == .paused(postId: "post_t", chapterId: "ch_01", elapsedMs: 500))
    #expect(await fixture.backend.isPaused)
    #expect(await fixture.publisher.latestMetadata?.playbackRate == 0)
  }

  @Test
  func progressComesFromTheBackendNotTheWallClock() async throws {
    let fixture = try await Self.makeFixture()
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    try await fixture.engine.startPlayback(postId: "post_t", preferences: .init())
    try await Task.sleep(nanoseconds: 300_000_000)
    #expect(await fixture.engine.currentElapsedMs() == 0)
    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 700)
    #expect(await fixture.engine.currentElapsedMs() == 700)
    #expect(await fixture.publisher.latestMetadata?.playbackRate == 1.0)
  }

  @Test
  func systemSuspensionBecomesAPauseThatResumes() async throws {
    let fixture = try await Self.makeFixture()
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    let engine = fixture.engine
    try await engine.startPlayback(postId: "post_t", preferences: .init())
    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 400)
    await fixture.backend.simulateSystemSuspensionForTesting()
    #expect(
      await engine.currentState() == .paused(postId: "post_t", chapterId: "ch_01", elapsedMs: 400))
    #expect(await fixture.publisher.latestMetadata?.playbackRate == 0)
    #expect(await engine.togglePlayPause() == .resumed)
    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 100)
    #expect(
      await engine.currentState()
        == .playingCloudPrimary(postId: "post_t", chapterId: "ch_01", elapsedMs: 500))
  }

  @Test
  func endOfTrackPausesAndReplaysFromStart() async throws {
    let fixture = try await Self.makeFixture()
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    let engine = fixture.engine
    try await engine.startPlayback(postId: "post_t", preferences: .init())
    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 10_000)
    #expect(
      await engine.currentState() == .paused(postId: "post_t", chapterId: "ch_02", elapsedMs: 2_400)
    )
    #expect(await engine.togglePlayPause() == .resumed)
    #expect(
      await engine.currentState()
        == .playingCloudPrimary(postId: "post_t", chapterId: "ch_01", elapsedMs: 0))
  }

  @Test
  func nextChapterMovesTheAudioToThatChapter() async throws {
    let fixture = try await Self.makeFixture()
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    try await fixture.engine.startPlayback(postId: "post_t", preferences: .init())
    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 300)
    await fixture.engine.handleRemoteNextChapter()
    #expect(await fixture.backend.transportSnapshot().positionMs == 1_200)
    await fixture.engine.seek(toMilliseconds: 600)
    #expect(await fixture.backend.transportSnapshot().positionMs == 600)
  }

  @Test
  func failedStreamDoesNotStickInBufferingAndAsksForRestart() async throws {
    let fixture = try await Self.makeFixture(
      streams: [.attempt(.httpError(statusCode: 402, jsonBody: "{}"))])
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    let engine = fixture.engine
    await #expect(throws: AudioEngineError.self) {
      try await engine.startPlayback(postId: "post_t", preferences: .init())
    }
    #expect(
      await engine.currentState() == .paused(postId: "post_t", chapterId: "ch_01", elapsedMs: 0))
    #expect(await engine.togglePlayPause() == .restartRequired(postId: "post_t"))
    #expect(await engine.playbackNeedsRetry())
  }

  @Test
  func pauseDuringBufferingIsKeptWhenAudioArrives() async throws {
    let fixture = try await Self.makeFixture()
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    let engine = fixture.engine
    await engine.preparePlayback(postId: "post_t")
    #expect(await engine.currentState() == .buffering(postId: "post_t"))
    #expect(await engine.togglePlayPause() == .paused)
    try await engine.startPlayback(postId: "post_t", preferences: .init())
    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 500)
    #expect(
      await engine.currentState() == .paused(postId: "post_t", chapterId: "ch_01", elapsedMs: 0))
  }

  @Test
  func localReadingPausesLikeCloudAudioOnTheSameTrack() async throws {
    let fixture = try await Self.makeFixture(isConnected: false)
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    let engine = fixture.engine
    try await engine.startPlayback(postId: "post_t", preferences: .init())
    #expect(
      await engine.currentState()
        == .playingLocalOfflineFallback(postId: "post_t", reason: .clientNetworkDisconnected))
    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 150)
    #expect(await engine.currentElapsedMs() == 150)

    await engine.pausePlayback()
    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 500)
    #expect(await engine.currentElapsedMs() == 150)  // paused means silent and frozen
    #expect(await fixture.publisher.latestMetadata?.playbackRate == 0)

    #expect(await engine.togglePlayPause() == .resumed)
    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 100)
    #expect(await engine.currentElapsedMs() == 250)

    // Interruptions apply to the local route too.
    await fixture.backend.simulateSystemSuspensionForTesting()
    _ = await engine.currentState()
    await fixture.backend.simulateInterruptionEndedForTesting(shouldResume: true)
    #expect(
      await engine.currentState()
        == .playingLocalOfflineFallback(postId: "post_t", reason: .clientNetworkDisconnected))
  }

  @Test
  func aNewStartCancelsTheLocalLineBeingSynthesized() async throws {
    let speech = GatedLocalSpeechSynthesizer()
    let fixture = try await Self.makeFixture(isConnected: false, synthesizer: speech)
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    let engine = fixture.engine
    let reading = Task { try await engine.startPlayback(postId: "post_t", preferences: .init()) }
    await speech.waitUntilStarted(count: 1)

    // A new start must cancel the old reading instead of letting it reach the track.
    let restart = Task { try await engine.startOfflineReading(postId: "post_t") }
    _ = try? await reading.value
    await speech.waitUntilStarted(count: 2)
    #expect(await speech.cancelCount >= 1)
    #expect(await fixture.backend.scheduledSpeechBuffers().isEmpty)
    let texts = await speech.startedTexts
    #expect(texts.count == 2)
    #expect(texts[1] == texts[0])  // the new reading starts over

    await speech.openGate()
    _ = try? await restart.value
    #expect(await fixture.backend.scheduledSpeechBuffers().count >= 1)
  }

  /// Full chain the user taps through: view model -> engine toggle -> restart via the starter.
  @Test @MainActor
  func tappingPlayAfterAFailedStreamRestartsItThroughTheViewModel() async throws {
    let fixture = try await Self.makeFixture(
      streams: [.attempt(.httpError(statusCode: 402, jsonBody: "{}")), .fixtureEvents])
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    let engine = fixture.engine
    let starter = ControllerBackedPlayback(controller: engine)
    let model = NowPlayingViewModel(
      controller: engine, resumer: engine, seeker: engine, epochMsProvider: { 0 })
    model.onRestartPlayback = { postId, prefs in
      await starter.startPlayback(postId: postId, preferences: prefs)
    }
    await starter.startPlayback(postId: "post_t")
    let reachedPaused = await Self.waitForState(engine) {
      if case .paused = $0 { true } else { false }
    }
    #expect(reachedPaused)
    await model.refresh()
    await model.togglePlayPause()
    let reachedPlaying = await Self.waitForState(engine) {
      if case .playingCloudPrimary = $0 { true } else { false }
    }
    #expect(reachedPlaying)
    #expect(!(await engine.playbackNeedsRetry()))
    await model.refresh()
    #expect(!model.isPlaybackFailed)
  }

  private static func waitForState(
    _ engine: PlaybackEngine, matching predicate: @Sendable (PlaybackSessionState) -> Bool
  ) async -> Bool {
    for _ in 0..<200 {
      if predicate(await engine.currentState()) { return true }
      try? await Task.sleep(nanoseconds: 10_000_000)
    }
    return false
  }
}
