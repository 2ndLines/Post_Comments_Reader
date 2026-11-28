import Foundation
import SharedKit

extension PlaybackTimelineTracker {
  func makeMetricsSnapshot(shaFailCount: Int, lastFailoverMs: Double, bufferedMs: Int)
    -> AudioEngineMetricsSnapshot
  {
    AudioEngineMetricsSnapshot(
      clientSha256VerifyFailTotal: shaFailCount, lastFailoverSwitchDurationMs: lastFailoverMs,
      bufferedAudioMs: bufferedMs, billedStandardDurationMs: billedStandardDurationMs,
      remainingQuotaMs: remainingQuotaMs, remainingMc: remainingMc,
      skippedPostIds: skippedPostIds, aiGeneratedDisclosure: aiGeneratedDisclosure,
      deepSynthesisWatermark: deepSynthesisWatermark
    )
  }

  /// `audibleRate` must be 0 whenever nothing is audible, otherwise the lock screen extrapolates a
  /// moving progress bar over silence.
  func buildNowPlayingSource(audibleRate: Double) -> SensitiveNowPlayingSource {
    let chapter = activeChapter
    return SensitiveNowPlayingSource(
      postId: activePostId ?? "", postTitle: activePostTitle, authorLabel: activeAuthorLabel,
      chapterTitle: chapter?.title ?? activePostTitle, subtitleSnippet: nil, hasArtwork: true,
      elapsedSec: Double(positionMs) / 1000.0,
      durationSec: Double(totalDurationMs) / 1000.0,
      playbackRate: audibleRate
    )
  }

  mutating func applyCheckpoint(_ ckpt: MeteringCheckpointEvent) {
    billedStandardDurationMs = ckpt.billedStandardDurationMs
    remainingQuotaMs = ckpt.remainingQuotaMs
    remainingMc = ckpt.remainingMc
  }

  mutating func applySessionMeta(_ meta: SessionMetaEvent) {
    aiGeneratedDisclosure = meta.complianceFlags.aiGeneratedDisclosure
    deepSynthesisWatermark = meta.complianceFlags.deepSynthesisWatermark
    if !meta.detectedSourceLang.isEmpty { activeSourceLang = meta.detectedSourceLang }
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

  /// Start of the chapter after the active one, if it has been streamed.
  var nextChapterStartMs: Int? {
    let next = currentChapterIndex + 1
    return chapters.indices.contains(next) ? chapters[next].startMs : nil
  }

  /// Start of the previous chapter, or 0 ms when already in the first chapter.
  var previousChapterStartMs: Int {
    guard currentChapterIndex > 0 else { return 0 }
    let previous = currentChapterIndex - 1
    return chapters.indices.contains(previous) ? chapters[previous].startMs : 0
  }
}
