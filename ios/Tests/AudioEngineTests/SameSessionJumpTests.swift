import CryptoKit
import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

/// A tap on any block moves playback within the post's session: verified audio is kept, the
/// track is rebuilt in post order from the tapped unit, and only missing audio is requested.
struct SameSessionJumpTests {
  private struct Fixture {
    let engine: PlaybackEngine
    let backend: InMemoryAudioRenderBackend
    let transport: MockStreamingTransport
  }

  private static let clipUrl = "https://global-edge.reader.internal/j.pcm"
  private static let unitIds = ["u1", "u2", "u3", "u4"]

  private static func meta() -> String {
    "data: {\"event\":\"session_meta\",\"ephemeral_task_id\":\"tsk_jump_1\",\"detected_source_lang\":\"zh-CN\",\"effective_target_lang\":\"zh-CN\",\"need_translation\":false,\"effective_cache_domain\":\"PUBLIC\",\"compliance_flags\":{\"ai_generated_disclosure\":true,\"deep_synthesis_watermark\":false},\"override_rejected_reason\":null}\n\n"
  }

  /// Seq n reads unit u<n>: one 1 s clip each.
  private static func utterance(_ seq: Int, post: CanonicalPost, sha: String) -> String {
    let unit = post.units[seq - 1]
    return
      "data: {\"event\":\"utterance_ready\",\"utterance_seq\":\(seq),\"utterance_id\":\"utt_\(seq)\",\"chapter_id\":\"ch_01\",\"utterance_kind\":\"SAME_LANG_VERBATIM\",\"unit_id\":\"\(unit.unitId)\",\"text_sha256\":\"\(unit.textSha256)\",\"voice_slot\":\"OP_DEDICATED\",\"emotion\":\"NEUTRAL\",\"pause_before_ms\":0,\"audio_descriptor\":{\"stream_url\":\"\(clipUrl)\",\"duration_ms\":1000,\"audio_sha256\":\"\(sha)\"}}\n\n"
  }

  /// Each attempt delivers its seqs in the given order, then closes normally.
  private static func makeFixture(attempts seqRuns: [[Int]]) async throws -> Fixture {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_jump_\(UUID().uuidString)")
    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)
    let units = unitIds.enumerated().map { index, unitId in
      CanonicalUnit(
        unitId: unitId, unitKind: index == 0 ? .postBody : .comment, authorId: "a\(index)",
        isAnonymous: false, parentId: nil, rawText: "第\(index + 1)段内容")
    }
    let post = CanonicalPost(
      postId: "post_jump", sourceUrl: "https://example.com/j", sourceDomain: "example.com",
      clientCacheDomain: .publicDomain, detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: units)
    try await postStore.savePost(post, nowEpochMs: 1_763_600_000_000)
    let pcm = PcmAudioCodec.encodePcmFloat32(
      PcmAudioBuffer(
        samples: Array(repeating: 0.05, count: 48_000), sampleRateHz: 48_000, channelCount: 1))
    let sha = SHA256.hash(data: pcm).map { String(format: "%02x", $0) }.joined()
    let attempts: [MockStreamAttempt] = seqRuns.map { seqs in
      let body = meta() + seqs.map { utterance($0, post: post, sha: sha) }.joined()
      return .stream(chunks: [Data(body.utf8)], dropAfterLastChunk: false, initialDelayMs: 0)
    }
    let transport = MockStreamingTransport(attempts: attempts)
    let backend = InMemoryAudioRenderBackend()
    let engine = makeTestEngine(
      postStore: postStore, keychain: keychain, cacheDirectory: dir.appendingPathComponent("c"),
      streamTransport: transport,
      audioTransport: MockAudioPayloadTransport(payloadsByUrl: [clipUrl: .success(pcm)]),
      renderBackend: backend)
    return Fixture(engine: engine, backend: backend, transport: transport)
  }

  private static func scheduledIds(_ fixture: Fixture, after count: Int = 0) async -> [String] {
    await fixture.backend.scheduledSpeechBuffers().dropFirst(count).map(\.utteranceId)
  }

  private static func requestJson(_ fixture: Fixture, _ index: Int) async -> [String: Any] {
    let bodies = await fixture.transport.capturedBodies
    let object = try? JSONSerialization.jsonObject(with: bodies[index])
    return object as? [String: Any] ?? [:]
  }

  @Test func `A jump to a ready block rebuilds the track locally and keeps earlier lines`()
    async throws
  {
    let fixture = try await Self.makeFixture(attempts: [[1, 2, 3, 4]])
    try await fixture.engine.startPlayback(postId: "post_jump", preferences: DirectorPreferences())
    let before = await fixture.backend.scheduledSpeechBuffers().count
    #expect(before == 4)

    try await fixture.engine.startPlayback(
      postId: "post_jump", preferences: DirectorPreferences(), startUnitId: "u3")

    #expect(await Self.scheduledIds(fixture, after: before) == ["utt_3", "utt_4"])
    #expect(await fixture.transport.capturedBodies.count == 1)  // everything was already here
    let entries = await fixture.engine.transcriptEntries(forPostId: "post_jump")
    #expect(entries.map(\.unitId) == Self.unitIds)
    #expect(entries.map(\.isAudioReady) == [true, true, true, true])
    #expect(entries.map(\.isOnTrack) == [false, false, true, true])
    #expect(entries[2].startMs == 0)
  }

  @Test func `A jump into a gap continues the same session and plays on in post order`()
    async throws
  {
    // The first stream started at u3 and ended before the head was synthesized.
    let fixture = try await Self.makeFixture(attempts: [[3, 4], [1, 2]])
    try await fixture.engine.startPlayback(
      postId: "post_jump", preferences: DirectorPreferences(), startUnitId: "u3")
    let before = await fixture.backend.scheduledSpeechBuffers().count
    #expect(await Self.scheduledIds(fixture) == ["utt_3", "utt_4"])

    try await fixture.engine.startPlayback(
      postId: "post_jump", preferences: DirectorPreferences(), startUnitId: "u1")

    // Only the missing audio was requested; the track then runs on through what was kept.
    let rebuilt = await Self.scheduledIds(fixture, after: before)
    #expect(rebuilt == ["utt_1", "utt_2", "utt_3", "utt_4"])
    let jump = await Self.requestJson(fixture, 1)
    #expect(jump["start_unit_id"] as? String == "u1")
    let cursor = jump["resume_cursor"] as? [String: Any]
    #expect(cursor?["ephemeral_task_id"] as? String == "tsk_jump_1")
    // Seqs 1 and 2 were missing, so the cursor never claimed them.
    #expect(cursor?["last_ack_utterance_seq"] as? Int == 0)
  }

  @Test func `Out-of-order arrivals wait for the gap and play in seq order`() async throws {
    // A stream that synthesized u3 and u4 first, then filled the head.
    let fixture = try await Self.makeFixture(attempts: [[3, 4, 1, 2]])
    try await fixture.engine.startPlayback(postId: "post_jump", preferences: DirectorPreferences())
    #expect(await Self.scheduledIds(fixture) == ["utt_1", "utt_2", "utt_3", "utt_4"])
  }
}
