import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

struct TranscriptMergeTests {
  private let post = CanonicalPost(
    postId: "p", sourceUrl: "https://example.com/p", sourceDomain: "example.com",
    clientCacheDomain: .publicDomain, detectedSourceLang: "zh-CN",
    videoChapter: VideoChapterDescriptor(
      hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
    units: [
      CanonicalUnit(
        unitId: "u0", unitKind: .postBody, authorId: "op", isAnonymous: false, parentId: nil,
        rawText: "正文"),
      CanonicalUnit(
        unitId: "u1", unitKind: .comment, authorId: "a", isAnonymous: false, parentId: nil,
        rawText: "第一条"),
      CanonicalUnit(
        unitId: "u2", unitKind: .comment, authorId: "b", isAnonymous: false, parentId: nil,
        rawText: "第二条"),
    ])

  private func card(seq: Int, unit: String?, kind: UtteranceKind) -> TranscriptCardEntry {
    TranscriptCardEntry(
      utteranceSeq: seq, utteranceId: "utt_\(seq)", chapterId: "ch_01", unitId: unit,
      utteranceKind: kind, originalText: unit == nil ? nil : "原文\(seq)", translatedText: nil,
      hostOrNoticeText: unit == nil ? "主持\(seq)" : nil)
  }

  @Test func `Full thread is listed with only synthesized blocks ready`() {
    let entries = PlaybackEngineTranscriptMapper.buildEntries(
      cards: [
        card(seq: 5, unit: nil, kind: .hostTransition),
        card(seq: 6, unit: "u2", kind: .sameLangVerbatim),
      ],
      timings: [
        UtteranceTimingEntry(utteranceSeq: 5, unitId: nil, startMs: 0, durationMs: 2_000),
        UtteranceTimingEntry(utteranceSeq: 6, unitId: "u2", startMs: 2_000, durationMs: 3_000),
      ],
      post: post, isStreamingCloud: true)
    #expect(entries.map(\.unitId) == ["u0", "u1", nil, "u2"])
    #expect(entries.map(\.isAudioReady) == [false, false, true, true])
    #expect(entries.map(\.id) == [0, 1, 2, 3])
    #expect(entries[3].startMs == 2_000)
  }

  @Test func `Before any audio arrives a cloud stream lists every block as not ready`() {
    let entries = PlaybackEngineTranscriptMapper.buildEntries(
      cards: [], timings: [], post: post, isStreamingCloud: true)
    #expect(entries.count == 3)
    #expect(entries.allSatisfy { !$0.isAudioReady })
    let local = PlaybackEngineTranscriptMapper.buildEntries(
      cards: [], timings: [], post: post, isStreamingCloud: false)
    #expect(local.allSatisfy { $0.isAudioReady })
  }

  @Test func `Ready lines off the track sort by seq and are not seekable`() {
    let entries = PlaybackEngineTranscriptMapper.buildEntries(
      cards: [
        card(seq: 3, unit: "u2", kind: .sameLangVerbatim),
        card(seq: 1, unit: "u0", kind: .sameLangVerbatim),
      ],
      timings: [
        UtteranceTimingEntry(utteranceSeq: 3, unitId: "u2", startMs: 0, durationMs: 2_000)
      ],
      post: post, isStreamingCloud: true)
    #expect(entries.map(\.unitId) == ["u0", "u1", "u2"])
    #expect(entries.map(\.isAudioReady) == [true, false, true])
    #expect(entries.map(\.isOnTrack) == [false, false, true])
  }

  @Test func `Start unit is encoded only when present`() throws {
    let fresh = OrchestrateRequestWire(
      post: post, languagePrefs: LanguagePreferences(), directorPrefs: DirectorPreferences(),
      resumeCursor: nil, startUnitId: "u2")
    let json = String(decoding: try JSONEncoder().encode(fresh), as: UTF8.self)
    #expect(json.contains("\"start_unit_id\":\"u2\""))
    let plain = OrchestrateRequestWire(
      post: post, languagePrefs: LanguagePreferences(), directorPrefs: DirectorPreferences(),
      resumeCursor: nil)
    let plainJson = String(decoding: try JSONEncoder().encode(plain), as: UTF8.self)
    #expect(!plainJson.contains("start_unit"))
  }
}
