import Combine
import Foundation
import SharedKit

/// Playback controls the core protocol does not carry; PlaybackEngine already implements them.
protocol PlaybackResuming: Sendable {
  func resumePlayback() async
  func setPlaybackRate(_ rate: Double) async
}

extension PlaybackEngine: PlaybackResuming {}

@MainActor
final class NowPlayingViewModel: ObservableObject {
  static let previousGuardSec = 3.0
  static let rewindStepSec = 10.0
  static let rateChoices: [Double] = [0.75, 1.0, 1.25, 1.5, 2.0]

  @Published private(set) var display = NowPlayingDisplay.idle
  @Published private(set) var rate = 1.0
  @Published private(set) var preferences: DirectorPreferences
  @Published private(set) var isLockScreenPrivate = false
  @Published private(set) var errorMessage: String?
  @Published private(set) var isTranslationShown = false
  @Published private(set) var isFavorite = false

  /// Script content is development stub data until the real transcript stream is wired.
  let transcript = StubTranscript.lines
  let totalDurationMs = StubTranscript.totalDurationMs
  var onToggleFavorite: (String, Bool) async -> Void = { _, _ in }

  var activeLineIndex: Int {
    min(transcript.count - 1, display.elapsedMs / 20_000)
  }
  var activeSpeaker: String { display.postId == nil ? "" : transcript[activeLineIndex].speaker }
  var activeSpeakerInitial: String { String(activeSpeaker.prefix(1)).uppercased() }
  var progressFraction: Double {
    totalDurationMs == 0 ? 0 : min(1, Double(display.elapsedMs) / Double(totalDurationMs))
  }
  var rateLabel: String { String(format: "%.1fx", rate) }

  static func format(milliseconds: Int) -> String {
    let total = max(0, milliseconds / 1_000)
    return String(format: "%02d:%02d", total / 60, total % 60)
  }

  func cycleRate() async {
    let choices = Self.rateChoices
    let next = choices.first { $0 > rate } ?? choices[0]
    await setRate(next)
  }

  func toggleTranslation() { isTranslationShown.toggle() }

  func toggleFavorite() async {
    guard let postId = display.postId else { return }
    isFavorite.toggle()
    await onToggleFavorite(postId, isFavorite)
  }

  private let controller: any PlaybackControlling
  private let resumer: any PlaybackResuming
  private let epochMsProvider: @Sendable () -> Int64

  init(
    controller: any PlaybackControlling, resumer: any PlaybackResuming,
    epochMsProvider: @escaping @Sendable () -> Int64,
    preferences: DirectorPreferences = DirectorPreferences()
  ) {
    self.controller = controller
    self.resumer = resumer
    self.epochMsProvider = epochMsProvider
    self.preferences = preferences
  }

  func refresh() async {
    display = NowPlayingDisplay(state: await controller.currentState())
  }

  func togglePlayPause() async {
    guard display.controlsEnabled else { return }
    if display.isPlaying {
      await controller.pausePlayback()
    } else if display.isPaused {
      await resumer.resumePlayback()
    }
    await refresh()
  }

  func nextChapter() async {
    guard display.controlsEnabled else { return }
    await controller.handleRemoteNextChapter()
    await refresh()
  }

  func previousOrRewind() async {
    guard display.controlsEnabled else { return }
    await controller.handleRemotePreviousOrRewind(
      prevGuardSec: Self.previousGuardSec, rewindStepSec: Self.rewindStepSec)
    await refresh()
  }

  func addBookmark() async {
    guard display.controlsEnabled else { return }
    do {
      try await controller.addBookmarkAtCurrentPosition(nowEpochMs: epochMsProvider())
    } catch {
      errorMessage = NowPlayingCopy.bookmark
    }
  }

  func setRate(_ value: Double) async {
    rate = value
    await resumer.setPlaybackRate(value)
  }

  func setLockScreenPrivacy(_ isEnabled: Bool) async {
    isLockScreenPrivate = isEnabled
    await controller.setLockScreenPrivacyEnabled(isEnabled)
  }

  /// Closed enumerations and switches only; a change restarts the current post with the new preferences.
  func update(preferences next: DirectorPreferences) async {
    preferences = next
    guard let postId = display.postId, display.controlsEnabled else { return }
    try? await controller.startPlayback(postId: postId, preferences: next)
    await refresh()
  }
}
