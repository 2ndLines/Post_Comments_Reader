import Foundation
import SharedKit

/// Maps streaming transcript cards and locally persisted posts into UI-ready transcript lines.
enum PlaybackEngineTranscriptMapper {
  private static let fallbackCharsPerSecond = 6
  private static let minimumLineDurationMs = 3_000

  /// With the post known, every unit is listed in post order and marked ready once its audio
  /// has arrived, so the listener sees the whole thread and can tap any block. A ready line is on
  /// the track when it has a timing there. `isStreamingCloud` is false for on-device reading,
  /// where every line can be spoken at once. Cards may arrive out of seq order after a jump.
  static func buildEntries(
    cards unordered: [TranscriptCardEntry],
    timings: [UtteranceTimingEntry],
    post: CanonicalPost?,
    isStreamingCloud: Bool = false
  ) -> [PlaybackTranscriptEntry] {
    let cards = unordered.sorted { $0.utteranceSeq < $1.utteranceSeq }
    guard let post else { return mapStreamingCards(cards, timings: timings, post: nil) }
    if cards.isEmpty { return mapCanonicalPost(post, isAudioReady: !isStreamingCloud) }
    return mergeReadyCards(mapStreamingCards(cards, timings: timings, post: post), into: post)
  }

  /// Ready lines take their unit's place in post order; a host line sits just before the unit
  /// it introduces. Units with no audio yet keep their text and are marked not ready.
  private static func mergeReadyCards(
    _ ready: [PlaybackTranscriptEntry], into post: CanonicalPost
  ) -> [PlaybackTranscriptEntry] {
    var readyByUnit: [String: [PlaybackTranscriptEntry]] = [:]
    var pendingHosts: [PlaybackTranscriptEntry] = []
    for entry in ready {
      guard let unitId = entry.unitId, entry.role != .host else {
        pendingHosts.append(entry)
        continue
      }
      readyByUnit[unitId, default: []].append(contentsOf: pendingHosts + [entry])
      pendingHosts = []
    }
    let trailing = pendingHosts
    var merged: [PlaybackTranscriptEntry] = []
    for unit in post.units {
      if let lines = readyByUnit.removeValue(forKey: unit.unitId) {
        merged.append(contentsOf: lines)
      } else {
        merged.append(canonicalEntry(for: unit, id: 0, startMs: 0, isAudioReady: false))
      }
    }
    // Ready lines whose unit isn't in the stored post (should not happen) stay visible.
    merged.append(contentsOf: readyByUnit.values.flatMap { $0 } + trailing)
    return merged.enumerated().map { index, entry in entry.withId(index) }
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
        durationMs: durationMs,
        isAudioReady: true,
        isOnTrack: timing != nil
      )
    }
  }

  private static func mapCanonicalPost(_ post: CanonicalPost, isAudioReady: Bool)
    -> [PlaybackTranscriptEntry]
  {
    var cursorMs = 0
    return post.units.enumerated().map { index, unit in
      let entry = canonicalEntry(
        for: unit, id: index, startMs: cursorMs, isAudioReady: isAudioReady)
      cursorMs += entry.durationMs
      return entry
    }
  }

  private static func canonicalEntry(
    for unit: CanonicalUnit, id: Int, startMs: Int, isAudioReady: Bool
  ) -> PlaybackTranscriptEntry {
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
    return PlaybackTranscriptEntry(
      id: id,
      unitId: unit.unitId,
      speaker: unit.isAnonymous ? "匿名作者" : unit.authorId,
      text: unit.cleanText,
      sourceText: "",
      role: role,
      startMs: startMs,
      durationMs: estimateDurationMs(for: unit.cleanText),
      isAudioReady: isAudioReady
    )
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

extension PlaybackTranscriptEntry {
  fileprivate func withId(_ newId: Int) -> PlaybackTranscriptEntry {
    PlaybackTranscriptEntry(
      id: newId, unitId: unitId, speaker: speaker, text: text, sourceText: sourceText, role: role,
      startMs: startMs, durationMs: durationMs, isAudioReady: isAudioReady,
      isOnTrack: isOnTrack)
  }
}
