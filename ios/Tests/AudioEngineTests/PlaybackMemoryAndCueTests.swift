import CryptoKit
import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

/// Resident PCM stays bounded (10 s preload window ahead, released speech behind) and chapter cues
/// sound when the chapter starts playing, not when its event arrives.
struct PlaybackMemoryAndCueTests {
  private struct Fixture {
    let engine: PlaybackEngine
    let backend: InMemoryAudioRenderBackend
    let directory: URL
  }

  private static let clipUrl = "https://global-edge.reader.internal/m.pcm"

  /// One chapter of `count` utterances; each is a 2 s clip after a 200 ms pause (2.2 s of track).
  private static func makeFixture(count: Int, retainBehindMs: Int) async throws -> Fixture {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_memory_\(UUID().uuidString)")
    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)
    let unit = CanonicalUnit(
      unitId: "u_long", unitKind: .postBody, authorId: "op", isAnonymous: false, parentId: nil,
      rawText: "一篇很长的主帖正文用于验证内存上限。")
    let post = CanonicalPost(
      postId: "post_long", sourceUrl: "https://example.com/l", sourceDomain: "example.com",
      clientCacheDomain: .publicDomain, detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [unit])
    try await postStore.savePost(post, nowEpochMs: 1_763_600_000_000)
    let pcm = PcmAudioCodec.encodePcmFloat32(
      PcmAudioBuffer(
        samples: Array(repeating: 0.05, count: 96_000), sampleRateHz: 48_000, channelCount: 1))
    let sha = SHA256.hash(data: pcm).map { String(format: "%02x", $0) }.joined()
    var events =
      "data: {\"event\":\"chapter_open\",\"chapter_id\":\"ch_01\",\"chapter_index\":0,\"title\":\"主贴\",\"earcon_cue\":\"TOPIC_SWITCH\"}\n\n"
    for seq in 1...count {
      events +=
        "data: {\"event\":\"utterance_ready\",\"utterance_seq\":\(seq),\"utterance_id\":\"utt_\(seq)\",\"chapter_id\":\"ch_01\",\"utterance_kind\":\"SAME_LANG_VERBATIM\",\"unit_id\":\"u_long\",\"text_sha256\":\"\(unit.textSha256)\",\"voice_slot\":\"OP_DEDICATED\",\"emotion\":\"NEUTRAL\",\"pause_before_ms\":200,\"audio_descriptor\":{\"stream_url\":\"\(clipUrl)\",\"duration_ms\":2000,\"audio_sha256\":\"\(sha)\"}}\n\n"
    }
    let backend = InMemoryAudioRenderBackend(retainBehindMs: retainBehindMs)
    let engine = makeTestEngine(
      postStore: postStore, keychain: keychain, cacheDirectory: dir.appendingPathComponent("c"),
      streamTransport: MockStreamingTransport(attempts: [
        .stream(chunks: [Data(events.utf8)], dropAfterLastChunk: false, initialDelayMs: 0)
      ]),
      audioTransport: MockAudioPayloadTransport(payloadsByUrl: [clipUrl: .success(pcm)]),
      renderBackend: backend)
    return Fixture(engine: engine, backend: backend, directory: dir)
  }

  /// Plays `totalMs` of audio in steps, letting the engine pump between steps like the UI does.
  private static func play(_ fixture: Fixture, totalMs: Int, stepMs: Int = 1_000) async {
    var playedMs = 0
    while playedMs < totalMs {
      await fixture.backend.advancePlayheadForTesting(byMilliseconds: stepMs)
      _ = await fixture.engine.currentState()
      playedMs += stepMs
    }
  }

  @Test
  func decodedAudioAheadStaysWithinThePreloadWindow() async throws {
    let fixture = try await Self.makeFixture(count: 14, retainBehindMs: 30_000)
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    try await fixture.engine.startPlayback(postId: "post_long", preferences: .init())

    let atStart = await fixture.backend.transportSnapshot()
    #expect(atStart.scheduledEndMs >= 10_000)
    #expect(atStart.scheduledEndMs <= 10_000 + 2_200)
    #expect(await fixture.engine.currentElapsedMs() == 0)

    await Self.play(fixture, totalMs: 6_000)
    let later = await fixture.backend.transportSnapshot()
    #expect(later.scheduledEndMs - later.positionMs <= 10_000 + 2_200)
    #expect(later.scheduledEndMs >= 16_000)
  }

  @Test
  func playedSpeechIsReleasedAndRestoredOnSeekBack() async throws {
    let fixture = try await Self.makeFixture(count: 14, retainBehindMs: 2_000)
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    try await fixture.engine.startPlayback(postId: "post_long", preferences: .init())
    await Self.play(fixture, totalMs: 24_000)

    // All 14 are rendered by now, but only ~2 s behind + ~10 s ahead (2.2 s each) keep samples.
    #expect(await fixture.backend.loadedSpeechSegmentCountForTesting() <= 7)

    await fixture.engine.seek(toMilliseconds: 0)
    #expect(await fixture.backend.unloadedSpeechSpans(fromMs: 0, throughMs: 10_000).isEmpty)
    #expect(
      await fixture.engine.currentState()
        == .playingCloudPrimary(postId: "post_long", chapterId: "ch_01", elapsedMs: 0))
    await Self.play(fixture, totalMs: 3_000)
    #expect(await fixture.engine.currentElapsedMs() == 3_000)
  }

  @Test
  func seekBeyondDecodedAudioDecodesUpToTheTarget() async throws {
    let fixture = try await Self.makeFixture(count: 14, retainBehindMs: 30_000)
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    try await fixture.engine.startPlayback(postId: "post_long", preferences: .init())
    await fixture.engine.seek(toMilliseconds: 25_000)
    let snapshot = await fixture.backend.transportSnapshot()
    #expect(snapshot.positionMs == 25_000)
    #expect(snapshot.isRendering)
  }

  @Test
  func chapterCueIsPlacedAtTheChapterStartNotPlayedOnArrival() async throws {
    let fixture = try await Self.makeFixture(count: 3, retainBehindMs: 30_000)
    defer { try? FileManager.default.removeItem(at: fixture.directory) }
    try await fixture.engine.startPlayback(postId: "post_long", preferences: .init())
    #expect(await fixture.backend.playedEarcons().isEmpty)
    #expect(await fixture.backend.scheduledCueLeadIns() == [.topicSwitch])
    #expect(await fixture.backend.scheduledCueStartsMs() == [0])
    // The cue rides inside the 200 ms lead-in: track timing is unchanged.
    #expect(await fixture.backend.transportSnapshot().scheduledEndMs == 3 * 2_200)
  }
}
