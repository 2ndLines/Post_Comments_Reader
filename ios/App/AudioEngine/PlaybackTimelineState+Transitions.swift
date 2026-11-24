import Foundation
import SharedKit

extension PlaybackTimelineTracker {
  func makeMetricsSnapshot(shaFailCount: Int, lastFailoverMs: Double, bufferedMs: Int)
    -> AudioEngineMetricsSnapshot
  {
    AudioEngineMetricsSnapshot(
      clientSha256VerifyFailTotal: shaFailCount, lastFailoverSwitchDurationMs: lastFailoverMs,
      bufferedAudioMs: bufferedMs, billedStandardDurationMs: billedStandardDurationMs,
      remainingQuotaMs: remainingQuotaMs, skippedPostIds: skippedPostIds,
      aiGeneratedDisclosure: aiGeneratedDisclosure, deepSynthesisWatermark: deepSynthesisWatermark
    )
  }

  func buildNowPlayingSource(playbackRate: Double) -> SensitiveNowPlayingSource {
    let chapter = activeChapter
    return SensitiveNowPlayingSource(
      postId: activePostId ?? "", postTitle: activePostTitle, authorLabel: activeAuthorLabel,
      chapterTitle: chapter?.title ?? activePostTitle, subtitleSnippet: nil, hasArtwork: true,
      elapsedSec: Double(currentChapterElapsedMs) / 1000.0,
      durationSec: Double(max(totalDurationMs, chapter?.totalDurationMs ?? 0)) / 1000.0,
      playbackRate: playbackRate
    )
  }

  mutating func applyPause(
    current: PlaybackSessionState, nowEpochMs: Int64, playbackRate: Double
  ) -> PlaybackSessionState {
    bankElapsed(nowEpochMs: nowEpochMs, playbackRate: playbackRate, keepRunning: false)
    let elapsed = currentChapterElapsedMs
    switch current {
    case .playingCloudPrimary(let postId, let chapterId, _):
      wasHedgedBeforePause = false
      pausedOfflineReason = nil
      return .paused(postId: postId, chapterId: chapterId, elapsedMs: elapsed)
    case .playingCloudHedgedSecondary(let postId, let chapterId, _):
      wasHedgedBeforePause = true
      pausedOfflineReason = nil
      return .paused(postId: postId, chapterId: chapterId, elapsedMs: elapsed)
    case .playingLocalOfflineFallback(let postId, let reason):
      wasHedgedBeforePause = false
      pausedOfflineReason = reason
      return .paused(
        postId: postId, chapterId: activeChapter?.chapterId ?? "ch_01", elapsedMs: elapsed)
    case .buffering(let postId):
      wasHedgedBeforePause = false
      pausedOfflineReason = nil
      return .paused(
        postId: postId, chapterId: activeChapter?.chapterId ?? "ch_01", elapsedMs: elapsed)
    default:
      return current
    }
  }

  mutating func applyResume(current: PlaybackSessionState, nowEpochMs: Int64)
    -> PlaybackSessionState
  {
    guard case .paused(let postId, let chapterId, let elapsedMs) = current else { return current }
    currentChapterElapsedMs = elapsedMs
    clockAnchorEpochMs = nowEpochMs
    if let offlineReason = pausedOfflineReason {
      pausedOfflineReason = nil
      return .playingLocalOfflineFallback(postId: postId, reason: offlineReason)
    }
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
    if !meta.detectedSourceLang.isEmpty { activeSourceLang = meta.detectedSourceLang }
  }

  mutating func applyOfflineOutcome(
    _ outcome: OfflineFallbackOutcome, reason: OfflineFallbackReason, nowEpochMs: Int64
  ) -> PlaybackSessionState {
    skippedPostIds = outcome.skippedPostIds
    if let activeId = outcome.activePostId {
      activePostId = activeId
      clockAnchorEpochMs = nowEpochMs
      return .playingLocalOfflineFallback(postId: activeId, reason: reason)
    }
    clockAnchorEpochMs = nil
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
    prevGuardSec: Double, rewindStepSec: Double, nowEpochMs: Int64, playbackRate: Double
  ) -> Bool {
    bankElapsed(
      nowEpochMs: nowEpochMs, playbackRate: playbackRate, keepRunning: clockAnchorEpochMs != nil)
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
