import Foundation
import SharedKit

/// Maps streaming transcript cards and locally persisted posts into UI-ready transcript lines.
enum PlaybackEngineTranscriptMapper {
  private static let fallbackCharsPerSecond = 6
  private static let minimumLineDurationMs = 3_000

  static func buildEntries(
    cards: [TranscriptCardEntry],
    timings: [UtteranceTimingEntry],
    post: CanonicalPost?
  ) -> [PlaybackTranscriptEntry] {
    if !cards.isEmpty {
      return mapStreamingCards(cards, timings: timings, post: post)
    }
    guard let post else { return [] }
    return mapCanonicalPost(post)
  }

  private static func mapStreamingCards(
    _ cards: [TranscriptCardEntry],
    timings: [UtteranceTimingEntry],
    post: CanonicalPost?
  ) -> [PlaybackTranscriptEntry] {
    let timingBySeq = Dictionary(uniqueKeysWithValues: timings.map { ($0.utteranceSeq, $0) })
    let unitsById = Dictionary(
      uniqueKeysWithValues: (post?.units ?? []).map { ($0.unitId, $0) })
    var cursorMs = 0
    return cards.enumerated().map { index, card in
      let unit = card.unitId.flatMap { unitsById[$0] }
      let timing = timingBySeq[card.utteranceSeq]
      let spokenText =
        card.translatedText ?? card.originalText ?? card.hostOrNoticeText ?? ""
      let startMs = timing?.startMs ?? cursorMs
      let durationMs = timing?.durationMs ?? estimateDurationMs(for: spokenText)
      cursorMs = max(cursorMs, startMs + durationMs)
      return PlaybackTranscriptEntry(
        id: index,
        unitId: card.unitId,
        speaker: speakerLabel(for: card, unit: unit),
        text: spokenText,
        sourceText: card.translatedText == nil ? "" : (card.originalText ?? ""),
        role: speakerRole(for: card, unit: unit),
        startMs: startMs,
        durationMs: durationMs
      )
    }
  }

  private static func mapCanonicalPost(_ post: CanonicalPost) -> [PlaybackTranscriptEntry] {
    var cursorMs = 0
    return post.units.enumerated().map { index, unit in
      let durationMs = estimateDurationMs(for: unit.cleanText)
      let role: TranscriptSpeakerRole =
        if unit.unitKind == .postBody || unit.unitKind == .videoTranscript {
          .postBody
        } else if unit.mediaOnlyType == .image {
          .imageOnly
        } else if unit.parentId != nil {
          .reply
        } else {
          .commenter
        }
      let speaker = unit.isAnonymous ? "匿名作者" : unit.authorId
      let entry = PlaybackTranscriptEntry(
        id: index,
        unitId: unit.unitId,
        speaker: speaker,
        text: unit.cleanText,
        sourceText: "",
        role: role,
        startMs: cursorMs,
        durationMs: durationMs
      )
      cursorMs += durationMs
      return entry
    }
  }

  private static func speakerRole(for card: TranscriptCardEntry, unit: CanonicalUnit?)
    -> TranscriptSpeakerRole
  {
    switch card.utteranceKind {
    case .hostTransition:
      return .host
    case .mediaNotice:
      return .imageOnly
    case .sameLangVerbatim, .crossLangTranslated:
      guard let unit else { return .commenter }
      if unit.unitKind == .postBody || unit.unitKind == .videoTranscript {
        return .postBody
      }
      return unit.parentId == nil ? .commenter : .reply
    }
  }

  private static func speakerLabel(for card: TranscriptCardEntry, unit: CanonicalUnit?) -> String {
    if card.utteranceKind == .hostTransition {
      return "主持人"
    }
    guard let unit else { return "评论" }
    return unit.isAnonymous ? "匿名作者" : unit.authorId
  }

  private static func estimateDurationMs(for text: String) -> Int {
    let charCount = max(1, text.count)
    return max(minimumLineDurationMs, (charCount * 1_000) / fallbackCharsPerSecond)
  }
}
