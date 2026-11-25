import Foundation
import MediaPlayer
import SharedKit

/// Maps hardware headphone clicks, CarPlay controls, and Siri/blind gestures
/// to PlaybackEngine chapter navigation, rewind guard, and bookmarking (SDD v2.6 Section 7.2).
public actor RemoteCommandRouter {
  private let engine: PlaybackEngine
  private let config: AudioRuntimeConfig
  private let clock: any AudioClock
  /// Starts a post again when there is nothing left to resume (failed stream, finished reading).
  private var restartHandler: (@Sendable (String) async -> Void)?

  public init(
    engine: PlaybackEngine,
    config: AudioRuntimeConfig = AudioRuntimeConfig(),
    clock: any AudioClock = SystemAudioClock()
  ) {
    self.engine = engine
    self.config = config
    self.clock = clock
  }

  public func setRestartHandler(_ handler: @escaping @Sendable (String) async -> Void) {
    restartHandler = handler
  }

  public func handleSingleClickToggle() async {
    if case .restartRequired(let postId) = await engine.togglePlayPause() {
      await restartHandler?(postId)
    }
  }

  public func handlePlayCommand() async {
    if await engine.isListenerPaused() { await handleSingleClickToggle() }
  }

  public func handlePauseCommand() async {
    await engine.pausePlayback()
  }

  public func handleDoubleClickNextChapter() async {
    await engine.handleRemoteNextChapter()
  }

  public func handleTripleClickPreviousOrRewind(
    prevGuardSec: Double? = nil,
    rewindStepSec: Double? = nil
  ) async {
    await engine.handleRemotePreviousOrRewind(
      prevGuardSec: prevGuardSec ?? config.prevGuardSec,
      rewindStepSec: rewindStepSec ?? config.rewindStepSec
    )
  }

  public func handleBookmarkCommand(nowEpochMs: Int64? = nil) async throws {
    let tsMs = if let nowEpochMs { nowEpochMs } else { await clock.nowEpochMs() }
    try await engine.addBookmarkAtCurrentPosition(nowEpochMs: tsMs)
  }

  @MainActor
  public func bindSystemRemoteCommandCenter() {
    let center = MPRemoteCommandCenter.shared()
    center.togglePlayPauseCommand.isEnabled = true
    center.togglePlayPauseCommand.addTarget { [weak self] _ in
      guard let self else { return .commandFailed }
      Task { await self.handleSingleClickToggle() }
      return .success
    }
    // Lock screen and Control Center send explicit play / pause, not a toggle.
    center.playCommand.isEnabled = true
    center.playCommand.addTarget { [weak self] _ in
      guard let self else { return .commandFailed }
      Task { await self.handlePlayCommand() }
      return .success
    }
    center.pauseCommand.isEnabled = true
    center.pauseCommand.addTarget { [weak self] _ in
      guard let self else { return .commandFailed }
      Task { await self.handlePauseCommand() }
      return .success
    }
    center.nextTrackCommand.isEnabled = true
    center.nextTrackCommand.addTarget { [weak self] _ in
      guard let self else { return .commandFailed }
      Task { await self.handleDoubleClickNextChapter() }
      return .success
    }
    center.previousTrackCommand.isEnabled = true
    center.previousTrackCommand.addTarget { [weak self] _ in
      guard let self else { return .commandFailed }
      Task { await self.handleTripleClickPreviousOrRewind() }
      return .success
    }
    // Bookmarks were removed in PRD v2.6.5; explicitly disable lock-screen bookmark control.
    center.bookmarkCommand.isEnabled = false
  }
}
