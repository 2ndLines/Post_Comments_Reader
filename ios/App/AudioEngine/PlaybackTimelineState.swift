import Foundation
import SharedKit

struct ChapterTimelineEntry: Sendable, Equatable {
  let chapterId: String
  let chapterIndex: Int
  let title: String
  var unitIds: [String]
  /// Where the chapter begins on the speech track (post-absolute).
  let startMs: Int
  var totalDurationMs: Int
}

struct UtteranceTimingEntry: Sendable, Equatable {
  let utteranceSeq: Int
  let unitId: String?
  /// Post-absolute start on the speech track, measured from the decoded audio.
  let startMs: Int
  let durationMs: Int
}

/// Post metadata plus the map from speech-track time to chapters and utterances.
///
/// It owns no clock. `positionMs` is only ever written from the render backend's snapshot, so every
/// derived value (active chapter, transcript line, lock-screen elapsed time) follows real audio.
struct PlaybackTimelineTracker: Sendable {
  var activePostId: String?
  var activePostTitle = ""
  var activeAuthorLabel = ""
  var activeSourceDomain = ""
  var activeSourceLang: String?
  var postUnitIds: [String] = []
  var chapters: [ChapterTimelineEntry] = []
  var utteranceTimings: [UtteranceTimingEntry] = []
  var announcedChapterIds: Set<String> = []
  var estimatedPostDurationMs = 0
  /// Last rendered position reported by the backend (post-absolute, rate independent).
  var positionMs = 0
  /// End of all audio handed to the backend, leading silences included.
  var scheduledEndMs = 0
  /// Declared length of verified utterances still waiting to be decoded (outside the preload window).
  var pendingDurationEstimateMs = 0
  var isUsingHedgedSecondary = false
  var billedStandardDurationMs = 0
  var remainingQuotaMs = 0
  var remainingMc = 0
  var skippedPostIds: [String] = []
  var aiGeneratedDisclosure = false
  var deepSynthesisWatermark = false

  mutating func resetForPost(_ post: CanonicalPost) {
    activePostId = post.postId
    let firstBody = post.units.first(where: { $0.unitKind == .postBody })
    activePostTitle = String((firstBody?.cleanText ?? post.postId).prefix(48))
    activeAuthorLabel = firstBody?.isAnonymous == true ? "匿名作者" : (firstBody?.authorId ?? "")
    activeSourceDomain = post.sourceDomain
    activeSourceLang = post.detectedSourceLang
    postUnitIds = post.units.map(\.unitId)
    chapters = []
    utteranceTimings = []
    announcedChapterIds = []
    let fallbackEntries = PlaybackEngineTranscriptMapper.buildEntries(
      cards: [], timings: [], post: post)
    estimatedPostDurationMs = fallbackEntries.map { $0.startMs + $0.durationMs }.max() ?? 0
    positionMs = 0
    scheduledEndMs = 0
    pendingDurationEstimateMs = 0
    isUsingHedgedSecondary = false
  }

  /// A jump rebuilds the track from the tapped unit: its timings start again at 0.
  mutating func resetTrack() {
    chapters = []
    utteranceTimings = []
    announcedChapterIds = []
    positionMs = 0
    scheduledEndMs = 0
    pendingDurationEstimateMs = 0
  }

  var totalDurationMs: Int {
    let fromTimings = utteranceTimings.map { $0.startMs + $0.durationMs }.max() ?? 0
    let streamed = max(fromTimings, scheduledEndMs) + pendingDurationEstimateMs
    return streamed > 0 ? streamed : estimatedPostDurationMs
  }

  /// Registers a chapter at the current end of the track. Returns whether it was newly announced.
  @discardableResult
  mutating func recordChapterOpen(_ event: ChapterOpenEvent, trackEndMs: Int) -> Bool {
    let isFirstAnnouncement = announcedChapterIds.insert(event.chapterId).inserted
    if !chapters.contains(where: { $0.chapterId == event.chapterId }) {
      chapters.append(
        ChapterTimelineEntry(
          chapterId: event.chapterId, chapterIndex: event.chapterIndex, title: event.title,
          unitIds: [], startMs: trackEndMs, totalDurationMs: 0))
    }
    return isFirstAnnouncement
  }

  mutating func recordUtterance(_ event: UtteranceReadyEvent, span: RenderedTrackSpan) {
    if !chapters.contains(where: { $0.chapterId == event.chapterId }) {
      chapters.append(
        ChapterTimelineEntry(
          chapterId: event.chapterId, chapterIndex: chapters.count, title: activePostTitle,
          unitIds: [], startMs: span.startMs, totalDurationMs: 0))
    }
    if let idx = chapters.firstIndex(where: { $0.chapterId == event.chapterId }) {
      if let unitId = event.unitId { chapters[idx].unitIds.append(unitId) }
      chapters[idx].totalDurationMs += span.durationMs
    }
    utteranceTimings.append(
      UtteranceTimingEntry(
        utteranceSeq: event.utteranceSeq, unitId: event.unitId,
        startMs: span.startMs, durationMs: max(0, span.durationMs)))
    scheduledEndMs = max(scheduledEndMs, span.startMs + span.durationMs)
  }

  /// A locally synthesized line. It joins the chapter being read (the cloud chapter it continues,
  /// if any) and gets a negative sequence number, which never collides with cloud utterances.
  mutating func recordLocalLine(unitId: String?, span: RenderedTrackSpan) {
    if let idx = chapters.indices.last {
      if let unitId { chapters[idx].unitIds.append(unitId) }
      chapters[idx].totalDurationMs += span.durationMs
    }
    let localCount = utteranceTimings.filter { $0.utteranceSeq < 0 }.count
    utteranceTimings.append(
      UtteranceTimingEntry(
        utteranceSeq: -(localCount + 1), unitId: unitId, startMs: span.startMs,
        durationMs: max(0, span.durationMs)))
    scheduledEndMs = max(scheduledEndMs, span.startMs + span.durationMs)
  }

  mutating func apply(_ snapshot: RenderTransportSnapshot) {
    positionMs = snapshot.positionMs
    scheduledEndMs = max(scheduledEndMs, snapshot.scheduledEndMs)
  }

  var currentChapterIndex: Int {
    chapters.lastIndex(where: { $0.startMs <= positionMs }) ?? 0
  }

  var activeChapter: ChapterTimelineEntry? {
    guard chapters.indices.contains(currentChapterIndex) else { return nil }
    return chapters[currentChapterIndex]
  }

  var activeChapterId: String { activeChapter?.chapterId ?? "ch_01" }

  /// Position inside the active chapter, as SDD §7.2 measures it for the previous-chapter guard.
  var chapterElapsedMs: Int { max(0, positionMs - (activeChapter?.startMs ?? 0)) }

  var activeUnitId: String {
    let playing = utteranceTimings.last(where: { $0.startMs <= positionMs })?.unitId
    return playing ?? activeChapter?.unitIds.first ?? "u_unknown"
  }

  /// 1-based subtitle number for the active unit (or a specified unitId), matching post unit order.
  func subtitleNumber(for unitId: String?) -> Int {
    if let unitId, let idx = postUnitIds.firstIndex(of: unitId) {
      return idx + 1
    }
    if let timingIdx = utteranceTimings.lastIndex(where: { $0.startMs <= positionMs }) {
      return timingIdx + 1
    }
    return 1
  }
}
