import CryptoKit
import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

/// Interruptions (calls, navigation prompts) resume by themselves only when the system says so and
/// the listener did not pause meanwhile; the audio session is handed back once nothing more plays.
struct PlaybackAudioSessionTests {
  private struct Fixture {
    let engine: PlaybackEngine
    let backend: InMemoryAudioRenderBackend
    let directory: URL
  }

  private static let clipUrl = "https://global-edge.reader.internal/s.pcm"

  /// One chapter of three utterances; each is a 1 s clip after a 200 ms pause (track 0-3600).
  private static func makeFixture() async throws -> Fixture {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_session_\(UUID().uuidString)")
    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)
    let unit = CanonicalUnit(
      unitId: "u_s", unitKind: .postBody, authorId: "op", isAnonymous: false, parentId: nil,
      rawText: "一段用于验证音频会话的主帖正文。")
    let post = CanonicalPost(
      postId: "post_s", sourceUrl: "https://example.com/s", sourceDomain: "example.com",
      clientCacheDomain: .publicDomain, detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [unit])
    try await postStore.savePost(post, nowEpochMs: 1_763_600_000_000)
    let pcm = PcmAudioCodec.encodePcmFloat32(
      PcmAudioBuffer(
        samples: Array(repeating: 0.05, count: 48_000), sampleRateHz: 48_000, channelCount: 1))
    let sha = SHA256.hash(data: pcm).map { String(format: "%02x", $0) }.joined()
    var events = ""
    for seq in 1...3 {
      events +=
        "data: {\"event\":\"utterance_ready\",\"utterance_seq\":\(seq),\"utterance_id\":\"utt_\(seq)\",\"chapter_id\":\"ch_01\",\"utterance_kind\":\"SAME_LANG_VERBATIM\",\"unit_id\":\"u_s\",\"text_sha256\":\"\(unit.textSha256)\",\"voice_slot\":\"OP_DEDICATED\",\"emotion\":\"NEUTRAL\",\"pause_before_ms\":200,\"audio_descriptor\":{\"stream_url\":\"\(clipUrl)\",\"duration_ms\":1000,\"audio_sha256\":\"\(sha)\"}}\n\n"
    }
    let backend = InMemoryAudioRenderBackend()
    let engine = makeTestEngine(
      postStore: postStore, keychain: keychain, cacheDirectory: dir.appendingPathComponent("c"),
      streamTransport: MockStreamingTransport(attempts: [
        .stream(chunks: [Data(events.utf8)], dropAfterLastChunk: false, initialDelayMs: 0)
      ]),
      audioTransport: MockAudioPayloadTransport(payloadsByUrl: [clipUrl: .success(pcm)]),
      renderBackend: backend)
    return Fixture(engine: engine, backend: backend, directory: dir)
  }

  @Test
  func interruptionEndingWithShouldResumeContinuesPlayback() async throws {
    let fixture = try await Self.makeFixture()
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    let engine = fixture.engine
    try await engine.startPlayback(postId: "post_s", preferences: .init())
    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 500)
    await fixture.backend.simulateSystemSuspensionForTesting()
    #expect(
      await engine.currentState() == .paused(postId: "post_s", chapterId: "ch_01", elapsedMs: 500))

    await fixture.backend.simulateInterruptionEndedForTesting(shouldResume: true)
    #expect(
      await engine.currentState()
        == .playingCloudPrimary(postId: "post_s", chapterId: "ch_01", elapsedMs: 500))
    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 300)
    #expect(await engine.currentElapsedMs() == 800)
  }

  @Test
  func shortInterruptionNeverObservedStillResumes() async throws {
    let fixture = try await Self.makeFixture()
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    let engine = fixture.engine
    try await engine.startPlayback(postId: "post_s", preferences: .init())
    // A navigation prompt shorter than the transport monitor's tick: begin and end between polls.
    await fixture.backend.simulateSystemSuspensionForTesting()
    await fixture.backend.simulateInterruptionEndedForTesting(shouldResume: true)
    #expect(
      await engine.currentState()
        == .playingCloudPrimary(postId: "post_s", chapterId: "ch_01", elapsedMs: 0))
  }

  @Test
  func interruptionWithoutShouldResumeWaitsForTheListener() async throws {
    let fixture = try await Self.makeFixture()
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    let engine = fixture.engine
    try await engine.startPlayback(postId: "post_s", preferences: .init())
    await fixture.backend.simulateSystemSuspensionForTesting()
    await fixture.backend.simulateInterruptionEndedForTesting(shouldResume: false)
    #expect(
      await engine.currentState() == .paused(postId: "post_s", chapterId: "ch_01", elapsedMs: 0))
    #expect(await engine.togglePlayPause() == .resumed)
    #expect(
      await engine.currentState()
        == .playingCloudPrimary(postId: "post_s", chapterId: "ch_01", elapsedMs: 0))
  }

  @Test
  func listenerPauseDuringInterruptionIsNotUndoneByShouldResume() async throws {
    let fixture = try await Self.makeFixture()
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    let engine = fixture.engine
    try await engine.startPlayback(postId: "post_s", preferences: .init())
    await fixture.backend.simulateSystemSuspensionForTesting()
    _ = await engine.currentState()
    await engine.pausePlayback()  // e.g. the lock-screen pause button during a call
    await fixture.backend.simulateInterruptionEndedForTesting(shouldResume: true)
    #expect(
      await engine.currentState() == .paused(postId: "post_s", chapterId: "ch_01", elapsedMs: 0))
    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 500)
    #expect(await engine.currentElapsedMs() == 0)
  }

  @Test
  func audioSessionIsReleasedOnceTheTrackEnds() async throws {
    let fixture = try await Self.makeFixture()
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    let engine = fixture.engine
    try await engine.startPlayback(postId: "post_s", preferences: .init())
    #expect(await fixture.backend.isAudioSessionActive)
    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 1_000)
    _ = await engine.currentState()
    #expect(await fixture.backend.audioSessionReleaseCount == 0)

    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 10_000)
    #expect(
      await engine.currentState() == .paused(postId: "post_s", chapterId: "ch_01", elapsedMs: 3_600)
    )
    #expect(await fixture.backend.audioSessionReleaseCount == 1)
    #expect(await !fixture.backend.isAudioSessionActive)

    // Replaying takes the session back.
    #expect(await engine.togglePlayPause() == .resumed)
    #expect(await fixture.backend.isAudioSessionActive)
  }
}
