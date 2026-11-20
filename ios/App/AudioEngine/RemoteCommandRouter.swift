import Foundation
import MediaPlayer
import SharedKit

/// Maps hardware headphone clicks, CarPlay controls, and Siri/blind gestures
/// to PlaybackEngine chapter navigation, rewind guard, and bookmarking (SDD v2.6 Section 7.2).
public actor RemoteCommandRouter {
  private let engine: PlaybackEngine
  private let config: AudioRuntimeConfig
  private let clock: any AudioClock

  public init(
    engine: PlaybackEngine,
    config: AudioRuntimeConfig = AudioRuntimeConfig(),
    clock: any AudioClock = SystemAudioClock()
  ) {
    self.engine = engine
    self.config = config
    self.clock = clock
  }

  public func handleSingleClickToggle() async {
    await engine.togglePlayPause()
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
    center.bookmarkCommand.isEnabled = true
    center.bookmarkCommand.addTarget { [weak self] _ in
      guard let self else { return .commandFailed }
      Task { try? await self.handleBookmarkCommand() }
      return .success
    }
  }
}
