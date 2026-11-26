import Foundation
import SharedKit

/// Tapping a block off the track moves playback there in the same session (synthesizing it first
/// when its audio isn't ready),
/// and handles cold-start restoration of the last played post and subtitle number.
extension NowPlayingViewModel {
  var activePostId: String? { display.postId ?? restoredPlayback?.postId }
  var canTogglePlayback: Bool { display.controlsEnabled || restoredPlayback != nil }
  var hasPreviousLine: Bool { activeLineIndex > 0 }
  var hasNextLine: Bool { activeLineIndex < transcript.count - 1 }

  static func format(rate: Double) -> String {
    rate == rate.rounded() ? String(format: "%.1fx", rate) : "\(rate)x"
  }

  static func format(milliseconds: Int) -> String {
    let total = max(0, milliseconds / 1_000)
    return String(format: "%02d:%02d", total / 60, total % 60)
  }

  func previousLine() async {
    if hasPreviousLine { await selectLine(transcript[activeLineIndex - 1]) }
  }

  func nextLine() async {
    if hasNextLine { await selectLine(transcript[activeLineIndex + 1]) }
  }

  func cycleRate() async {
    await setRate(Self.rateChoices.first { $0 > rate } ?? Self.rateChoices[0])
  }

  func toggleTranslation() { isTranslationShown.toggle() }

  func toggleFavorite() async {
    guard let postId = activePostId else { return }
    isFavorite.toggle()
    await onToggleFavorite(postId, isFavorite)
  }

  var miniBarSubtitle: String {
    if display.postId != nil { return activeSpeaker }
    guard let restored = restoredPlayback else { return "" }
    return Self.subtitleNumberLabel(restored.subtitleNumber)
  }

  var restoredPlaybackBannerText: String? {
    guard display.postId == nil, let restored = restoredPlayback else { return nil }
    let prefix = String(appLocalized: "上次听到")
    return "\(prefix)：\(Self.subtitleNumberLabel(restored.subtitleNumber))"
  }

  static func subtitleNumberLabel(_ number: Int) -> String {
    "\(String(appLocalized: "字幕")) #\(max(1, number))"
  }

  func restoreLastPlayback(_ record: PlaybackPositionRecord?) async {
    restoredPlayback = record
    guard let record else {
      if display.postId == nil {
        transcript = []
        totalDurationMs = 0
        activeLineIndex = 0
      }
      return
    }
    guard display.postId == nil else { return }
    let entries = await controller.transcriptEntries(forPostId: record.postId)
    transcript = entries.map(TranscriptLine.init(entry:))
    let computedDuration = entries.map { $0.startMs + $0.durationMs }.max() ?? 0
    totalDurationMs = computedDuration > 0 ? max(computedDuration, 1_000) : 0
    if let unitId = record.subtitleUnitId,
      let matched = transcript.first(where: { $0.unitId == unitId })
    {
      activeLineIndex = matched.id
    } else if !transcript.isEmpty {
      activeLineIndex = min(max(0, record.subtitleNumber - 1), transcript.count - 1)
    } else {
      activeLineIndex = 0
    }
    isFavorite = await favoriteStatus(record.postId)
  }

  func playRestoredPlayback() async {
    guard let restored = restoredPlayback else { return }
    let fallbackIndex = max(0, restored.subtitleNumber - 1)
    let resolvedUnitId =
      restored.subtitleUnitId
      ?? (transcript.indices.contains(fallbackIndex) ? transcript[fallbackIndex].unitId : nil)
    await startPlaybackAtSubtitle(postId: restored.postId, unitId: resolvedUnitId)
  }

  func jumpToRestoredOrLine(_ line: TranscriptLine) async {
    guard let restored = restoredPlayback else { return }
    await startPlaybackAtSubtitle(
      postId: restored.postId, unitId: line.unitId ?? restored.subtitleUnitId)
  }

  private func startPlaybackAtSubtitle(postId: String, unitId: String?) async {
    pendingJumpUnitId = unitId
    if let unitId, let onJumpToUnit {
      await onJumpToUnit(postId, unitId, preferences)
    } else if let unitId {
      let target = controller
      let prefs = preferences
      Task {
        try? await target.startPlayback(postId: postId, preferences: prefs, startUnitId: unitId)
      }
    } else {
      await restartCurrentPost(postId: postId, prefs: preferences)
    }
    await refresh()
  }

  func jump(to line: TranscriptLine) async {
    guard let unitId = line.unitId, let postId = display.postId else { return }
    await startPlaybackAtSubtitle(postId: postId, unitId: unitId)
  }

  /// The tapped block is active while it waits; otherwise the ready line playing at `elapsedMs`.
  /// Lines are in post order while audio follows the script, so this takes the latest start.
  func activeLineId(atElapsedMs elapsedMs: Int) -> Int {
    if let pendingJumpUnitId {
      let pending = transcript.first { $0.unitId == pendingJumpUnitId }
      if let pending, !pending.isOnTrack { return pending.id }
      self.pendingJumpUnitId = nil
    }
    let playing = transcript.filter { $0.isOnTrack && $0.startMs <= elapsedMs }
      .max { $0.startMs < $1.startMs }
    return playing?.id ?? 0
  }

  /// True for the block that was tapped and is still waiting for its audio.
  func isAwaitingAudio(_ line: TranscriptLine) -> Bool {
    guard let pendingJumpUnitId, !line.isAudioReady else { return false }
    return line.unitId == pendingJumpUnitId
  }
}
