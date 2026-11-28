import Foundation
import MediaPlayer
import SharedKit
import os

public enum RemoteCommandAction: Sendable, Equatable {
  case togglePlayPause
  case play
  case pause
  case nextChapter
  case previousChapter
}

/// Maps hardware headphone clicks, CarPlay controls, and Siri/blind gestures
/// to PlaybackEngine chapter navigation and bookmarking.
public actor RemoteCommandRouter {
  private let engine: PlaybackEngine
  private let config: AudioRuntimeConfig
  private let clock: any AudioClock
  private let forceUpgradeLockState = OSAllocatedUnfairLock(initialState: false)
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

  public var isCommandsLockedForForceUpgrade: Bool {
    forceUpgradeLockState.withLock { $0 }
  }

  public func setCommandsLockedForForceUpgrade(_ locked: Bool) async {
    forceUpgradeLockState.withLock { $0 = locked }
    await applySystemCommandEnabledState(isEnabled: !locked)
  }

  public func setRestartHandler(_ handler: @escaping @Sendable (String) async -> Void) {
    restartHandler = handler
  }

  public func handleSingleClickToggle() async {
    guard !isCommandsLockedForForceUpgrade else { return }
    if case .restartRequired(let postId) = await engine.togglePlayPause() {
      await restartHandler?(postId)
    }
  }

  public func handlePlayCommand() async {
    guard !isCommandsLockedForForceUpgrade else { return }
    if await engine.isListenerPaused() { await handleSingleClickToggle() }
  }

  public func handlePauseCommand() async {
    guard !isCommandsLockedForForceUpgrade else { return }
    await engine.pausePlayback()
  }

  public func handleDoubleClickNextChapter() async {
    guard !isCommandsLockedForForceUpgrade else { return }
    await engine.handleRemoteNextChapter()
  }

  public func handleTripleClickPreviousChapter() async {
    guard !isCommandsLockedForForceUpgrade else { return }
    await engine.handleRemotePreviousChapter()
  }

  public func handleBookmarkCommand(nowEpochMs: Int64? = nil) async throws {
    guard !isCommandsLockedForForceUpgrade else { return }
    let tsMs = if let nowEpochMs { nowEpochMs } else { await clock.nowEpochMs() }
    try await engine.addBookmarkAtCurrentPosition(nowEpochMs: tsMs)
  }

  /// Synchronously gates MPRemoteCommandCenter targets; returns `.commandFailed` immediately when locked.
  public nonisolated func handleSystemRemoteCommand(_ action: RemoteCommandAction)
    -> MPRemoteCommandHandlerStatus
  {
    guard !forceUpgradeLockState.withLock({ $0 }) else { return .commandFailed }
    Task { await self.dispatch(action) }
    return .success
  }

  @MainActor
  public func bindSystemRemoteCommandCenter() {
    let center = MPRemoteCommandCenter.shared()
    let isEnabled = !forceUpgradeLockState.withLock { $0 }
    center.togglePlayPauseCommand.isEnabled = isEnabled
    center.togglePlayPauseCommand.addTarget { [weak self] _ in
      guard let self else { return .commandFailed }
      return self.handleSystemRemoteCommand(.togglePlayPause)
    }
    // Lock screen and Control Center send explicit play / pause, not a toggle.
    center.playCommand.isEnabled = isEnabled
    center.playCommand.addTarget { [weak self] _ in
      guard let self else { return .commandFailed }
      return self.handleSystemRemoteCommand(.play)
    }
    center.pauseCommand.isEnabled = isEnabled
    center.pauseCommand.addTarget { [weak self] _ in
      guard let self else { return .commandFailed }
      return self.handleSystemRemoteCommand(.pause)
    }
    center.nextTrackCommand.isEnabled = isEnabled
    center.nextTrackCommand.addTarget { [weak self] _ in
      guard let self else { return .commandFailed }
      return self.handleSystemRemoteCommand(.nextChapter)
    }
    center.previousTrackCommand.isEnabled = isEnabled
    center.previousTrackCommand.addTarget { [weak self] _ in
      guard let self else { return .commandFailed }
      return self.handleSystemRemoteCommand(.previousChapter)
    }
    // Bookmarks were removed in PRD v2.6.5; explicitly disable lock-screen bookmark control.
    center.bookmarkCommand.isEnabled = false
  }

  private func dispatch(_ action: RemoteCommandAction) async {
    switch action {
    case .togglePlayPause: await handleSingleClickToggle()
    case .play: await handlePlayCommand()
    case .pause: await handlePauseCommand()
    case .nextChapter: await handleDoubleClickNextChapter()
    case .previousChapter: await handleTripleClickPreviousChapter()
    }
  }

  @MainActor
  private func applySystemCommandEnabledState(isEnabled: Bool) {
    let center = MPRemoteCommandCenter.shared()
    center.togglePlayPauseCommand.isEnabled = isEnabled
    center.playCommand.isEnabled = isEnabled
    center.pauseCommand.isEnabled = isEnabled
    center.nextTrackCommand.isEnabled = isEnabled
    center.previousTrackCommand.isEnabled = isEnabled
    center.bookmarkCommand.isEnabled = false
  }
}
