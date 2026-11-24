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
  var chapters: [ChapterTimelineEntry] = []
  var utteranceTimings: [UtteranceTimingEntry] = []
  var announcedChapterIds: Set<String> = []
  var currentChapterIndex = 0
  var currentChapterElapsedMs = 0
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
    chapters = []
    utteranceTimings = []
    announcedChapterIds = []
    currentChapterIndex = 0
    currentChapterElapsedMs = 0
    isUsingHedgedSecondary = false
    wasHedgedBeforePause = false
  }

  @discardableResult
  mutating func recordChapterOpen(_ event: ChapterOpenEvent) -> Bool {
    let isFirstAnnouncement = announcedChapterIds.insert(event.chapterId).inserted
    if !chapters.contains(where: { $0.chapterId == event.chapterId }) {
      chapters.append(
        ChapterTimelineEntry(
          chapterId: event.chapterId,
          chapterIndex: event.chapterIndex,
          title: event.title,
          unitIds: [],
          totalDurationMs: 0
        )
      )
    }
    return isFirstAnnouncement
  }

  mutating func recordUtterance(_ event: UtteranceReadyEvent) {
    if !chapters.contains(where: { $0.chapterId == event.chapterId }) {
      chapters.append(
        ChapterTimelineEntry(
          chapterId: event.chapterId,
          chapterIndex: chapters.count,
          title: activePostTitle,
          unitIds: [],
          totalDurationMs: 0
        )
      )
    }
    if let idx = chapters.firstIndex(where: { $0.chapterId == event.chapterId }) {
      if let unitId = event.unitId {
        chapters[idx].unitIds.append(unitId)
      }
      chapters[idx].totalDurationMs += event.audioDescriptor.durationMs
    }
    let startMs = utteranceTimings.last.map { $0.startMs + $0.durationMs } ?? 0
    utteranceTimings.append(
      UtteranceTimingEntry(
        utteranceSeq: event.utteranceSeq,
        unitId: event.unitId,
        startMs: startMs,
        durationMs: max(0, event.audioDescriptor.durationMs)
      )
    )
  }

  mutating func applySeek(toMilliseconds positionMs: Int) {
    let targetMs = max(0, positionMs)
    guard !chapters.isEmpty else {
      currentChapterElapsedMs = targetMs
      return
    }
    var accumulatedMs = 0
    for (idx, chapter) in chapters.enumerated() {
      let chapterEnd = accumulatedMs + max(1, chapter.totalDurationMs)
      if targetMs < chapterEnd || idx == chapters.count - 1 {
        currentChapterIndex = idx
        currentChapterElapsedMs = max(0, targetMs - accumulatedMs)
        return
      }
      accumulatedMs += chapter.totalDurationMs
    }
  }

  var activeChapter: ChapterTimelineEntry? {
    guard chapters.indices.contains(currentChapterIndex) else { return nil }
    return chapters[currentChapterIndex]
  }

  var activeUnitId: String {
    activeChapter?.unitIds.first ?? "u_unknown"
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

  func makeMetricsSnapshot(
    shaFailCount: Int,
    lastFailoverMs: Double,
    bufferedMs: Int
  ) -> AudioEngineMetricsSnapshot {
    AudioEngineMetricsSnapshot(
      clientSha256VerifyFailTotal: shaFailCount,
      lastFailoverSwitchDurationMs: lastFailoverMs,
      bufferedAudioMs: bufferedMs,
      billedStandardDurationMs: billedStandardDurationMs,
      remainingQuotaMs: remainingQuotaMs,
      skippedPostIds: skippedPostIds,
      aiGeneratedDisclosure: aiGeneratedDisclosure,
      deepSynthesisWatermark: deepSynthesisWatermark
    )
  }

  func buildNowPlayingSource(playbackRate: Double) -> SensitiveNowPlayingSource {
    let chapter = activeChapter
    return SensitiveNowPlayingSource(
      postId: activePostId ?? "",
      postTitle: activePostTitle,
      authorLabel: activeAuthorLabel,
      chapterTitle: chapter?.title ?? activePostTitle,
      subtitleSnippet: nil,
      hasArtwork: true,
      elapsedSec: Double(currentChapterElapsedMs) / 1000.0,
      durationSec: Double(chapter?.totalDurationMs ?? 0) / 1000.0,
      playbackRate: playbackRate
    )
  }

  mutating func applyPause(current: PlaybackSessionState) -> PlaybackSessionState {
    switch current {
    case .playingCloudPrimary(let postId, let chapterId, let elapsedMs):
      wasHedgedBeforePause = false
      return .paused(postId: postId, chapterId: chapterId, elapsedMs: elapsedMs)
    case .playingCloudHedgedSecondary(let postId, let chapterId, let elapsedMs):
      wasHedgedBeforePause = true
      return .paused(postId: postId, chapterId: chapterId, elapsedMs: elapsedMs)
    default:
      return current
    }
  }

  func applyResume(current: PlaybackSessionState) -> PlaybackSessionState {
    guard case .paused(let postId, let chapterId, let elapsedMs) = current else { return current }
    return wasHedgedBeforePause
      ? .playingCloudHedgedSecondary(postId: postId, chapterId: chapterId, elapsedMs: elapsedMs)
      : .playingCloudPrimary(postId: postId, chapterId: chapterId, elapsedMs: elapsedMs)
  }

  mutating func applyCheckpoint(_ ckpt: MeteringCheckpointEvent) {
    billedStandardDurationMs = ckpt.billedStandardDurationMs
    remainingQuotaMs = ckpt.remainingQuotaMs
  }

  mutating func applySessionMeta(_ meta: SessionMetaEvent) {
    aiGeneratedDisclosure = meta.complianceFlags.aiGeneratedDisclosure
    deepSynthesisWatermark = meta.complianceFlags.deepSynthesisWatermark
  }

  mutating func applyOfflineOutcome(
    _ outcome: OfflineFallbackOutcome,
    reason: OfflineFallbackReason
  ) -> PlaybackSessionState {
    skippedPostIds = outcome.skippedPostIds
    if let activeId = outcome.activePostId {
      activePostId = activeId
      return .playingLocalOfflineFallback(postId: activeId, reason: reason)
    }
    return .idle
  }

  static func isNonFallbackError(_ error: AudioEngineError) -> Bool {
    switch error {
    case .quotaExhaustedUpgradeRequired, .tierUpgradeRequired, .dailyFupExceeded,
      .regionBindingMismatch, .spkiPinningFailed:
      return true
    case .httpError(let statusCode, _, _, _):
      return [402, 403, 429].contains(statusCode)
    default:
      return false
    }
  }

  mutating func applyPreviousOrRewind(
    prevGuardSec: Double,
    rewindStepSec: Double
  ) -> Bool {
    let elapsedSec = Double(currentChapterElapsedMs) / 1000.0
    if elapsedSec <= prevGuardSec {
      currentChapterIndex = max(0, currentChapterIndex - 1)
      currentChapterElapsedMs = 0
      return true
    }
    currentChapterElapsedMs = max(0, currentChapterElapsedMs - Int(rewindStepSec * 1000.0))
    return false
  }
}
