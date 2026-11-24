import Foundation
import SharedKit

struct ChapterTimelineEntry: Sendable, Equatable {
  let chapterId: String
  let chapterIndex: Int
  let title: String
  var unitIds: [String]
  var totalDurationMs: Int
}

struct UtteranceTimingEntry: Sendable, Equatable {
  let utteranceSeq: Int
  let unitId: String?
  let startMs: Int
  let durationMs: Int
}

struct PlaybackTimelineTracker: Sendable {
  var activePostId: String?
  var activePostTitle = ""
  var activeAuthorLabel = ""
  var activeSourceDomain = ""
  var activeSourceLang: String?
  var chapters: [ChapterTimelineEntry] = []
  var utteranceTimings: [UtteranceTimingEntry] = []
  var announcedChapterIds: Set<String> = []
  var currentChapterIndex = 0
  var currentChapterElapsedMs = 0
  var estimatedPostDurationMs = 0
  var clockAnchorEpochMs: Int64?
  var pausedOfflineReason: OfflineFallbackReason?
  var isUsingHedgedSecondary = false
  var wasHedgedBeforePause = false
  var billedStandardDurationMs = 0
  var remainingQuotaMs = 0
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
    chapters = []
    utteranceTimings = []
    announcedChapterIds = []
    currentChapterIndex = 0
    currentChapterElapsedMs = 0
    let fallbackEntries = PlaybackEngineTranscriptMapper.buildEntries(
      cards: [], timings: [], post: post)
    estimatedPostDurationMs = fallbackEntries.map { $0.startMs + $0.durationMs }.max() ?? 0
    clockAnchorEpochMs = nil
    pausedOfflineReason = nil
    isUsingHedgedSecondary = false
    wasHedgedBeforePause = false
  }

  var totalDurationMs: Int {
    let fromTimings = utteranceTimings.map { $0.startMs + $0.durationMs }.max() ?? 0
    let fromChapters = chapters.reduce(0) { $0 + $1.totalDurationMs }
    let streamed = max(fromTimings, fromChapters)
    return streamed > 0 ? streamed : estimatedPostDurationMs
  }

  func liveElapsedMs(nowEpochMs: Int64, playbackRate: Double) -> Int {
    guard let anchor = clockAnchorEpochMs else { return max(0, currentChapterElapsedMs) }
    let deltaMs = max(0, nowEpochMs - anchor)
    let advanced = Int((Double(deltaMs) * playbackRate).rounded())
    let raw = max(0, currentChapterElapsedMs + advanced)
    return totalDurationMs > 0 ? min(raw, totalDurationMs) : raw
  }

  mutating func bankElapsed(nowEpochMs: Int64, playbackRate: Double, keepRunning: Bool) {
    currentChapterElapsedMs = liveElapsedMs(nowEpochMs: nowEpochMs, playbackRate: playbackRate)
    clockAnchorEpochMs = keepRunning ? nowEpochMs : nil
  }

  mutating func startClockIfNeeded(nowEpochMs: Int64) {
    if clockAnchorEpochMs == nil {
      clockAnchorEpochMs = nowEpochMs
    }
  }

  @discardableResult
  mutating func recordChapterOpen(_ event: ChapterOpenEvent) -> Bool {
    let isFirstAnnouncement = announcedChapterIds.insert(event.chapterId).inserted
    if !chapters.contains(where: { $0.chapterId == event.chapterId }) {
      chapters.append(
        ChapterTimelineEntry(
          chapterId: event.chapterId, chapterIndex: event.chapterIndex, title: event.title,
          unitIds: [], totalDurationMs: 0
        )
      )
    }
    return isFirstAnnouncement
  }

  mutating func recordUtterance(_ event: UtteranceReadyEvent, nowEpochMs: Int64) {
    if !chapters.contains(where: { $0.chapterId == event.chapterId }) {
      chapters.append(
        ChapterTimelineEntry(
          chapterId: event.chapterId, chapterIndex: chapters.count, title: activePostTitle,
          unitIds: [], totalDurationMs: 0
        )
      )
    }
    if let idx = chapters.firstIndex(where: { $0.chapterId == event.chapterId }) {
      if let unitId = event.unitId { chapters[idx].unitIds.append(unitId) }
      chapters[idx].totalDurationMs += event.audioDescriptor.durationMs
    }
    let startMs = utteranceTimings.last.map { $0.startMs + $0.durationMs } ?? 0
    utteranceTimings.append(
      UtteranceTimingEntry(
        utteranceSeq: event.utteranceSeq, unitId: event.unitId,
        startMs: startMs, durationMs: max(0, event.audioDescriptor.durationMs)
      )
    )
    startClockIfNeeded(nowEpochMs: nowEpochMs)
  }

  mutating func applySeek(toMilliseconds positionMs: Int, nowEpochMs: Int64, isRunning: Bool) {
    let targetMs = max(0, positionMs)
    currentChapterElapsedMs = targetMs
    clockAnchorEpochMs = isRunning ? nowEpochMs : nil
    guard !chapters.isEmpty else { return }
    var accumulatedMs = 0
    for (idx, chapter) in chapters.enumerated() {
      let chapterEnd = accumulatedMs + max(1, chapter.totalDurationMs)
      if targetMs < chapterEnd || idx == chapters.count - 1 {
        currentChapterIndex = idx
        return
      }
      accumulatedMs += chapter.totalDurationMs
    }
  }

  var activeChapter: ChapterTimelineEntry? {
    guard chapters.indices.contains(currentChapterIndex) else { return nil }
    return chapters[currentChapterIndex]
  }

  var activeUnitId: String { activeChapter?.unitIds.first ?? "u_unknown" }

  func resolvedState(current: PlaybackSessionState, nowEpochMs: Int64, playbackRate: Double)
    -> PlaybackSessionState
  {
    let elapsed = liveElapsedMs(nowEpochMs: nowEpochMs, playbackRate: playbackRate)
    switch current {
    case .playingCloudPrimary(let postId, let chapterId, _):
      return .playingCloudPrimary(postId: postId, chapterId: chapterId, elapsedMs: elapsed)
    case .playingCloudHedgedSecondary(let postId, let chapterId, _):
      return .playingCloudHedgedSecondary(postId: postId, chapterId: chapterId, elapsedMs: elapsed)
    default:
      return current
    }
  }

  func nextPlayingState(current: PlaybackSessionState) -> PlaybackSessionState {
    guard let postId = activePostId else { return current }
    let chapterId = activeChapter?.chapterId ?? "ch_01"
    if case .paused = current {
      return .paused(postId: postId, chapterId: chapterId, elapsedMs: currentChapterElapsedMs)
    }
    if isUsingHedgedSecondary {
      return .playingCloudHedgedSecondary(
        postId: postId, chapterId: chapterId, elapsedMs: currentChapterElapsedMs
      )
    }
    return .playingCloudPrimary(
      postId: postId, chapterId: chapterId, elapsedMs: currentChapterElapsedMs
    )
  }
}
