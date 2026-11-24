import Combine
import Foundation
import SharedKit

@MainActor
final class NowPlayingViewModel: ObservableObject {
  static let previousGuardSec = 3.0
  static let rewindStepSec = 10.0
  static let rateChoices: [Double] = [1.0, 1.25, 1.5, 2.0]

  @Published private(set) var display = NowPlayingDisplay.idle
  @Published private(set) var rate = 1.0
  @Published private(set) var preferences: DirectorPreferences
  @Published private(set) var isLockScreenPrivate = false
  @Published private(set) var errorMessage: String?
  @Published private(set) var isTranslationShown = false
  @Published private(set) var isFavorite = false

  /// Starts with development fixture lines and swaps to live core entries once a post streams.
  @Published private(set) var transcript = StubTranscript.lines
  @Published private(set) var totalDurationMs = StubTranscript.totalDurationMs
  var onToggleFavorite: (String, Bool) async -> Void = { _, _ in }
  var favoriteStatus: (String) async -> Bool = { _ in false }
  var onPreferencesUpdated: (DirectorPreferences) async -> Void = { _ in }

  /// The playback position. Only the progress views observe it, so a per-second tick leaves the rest
  /// of the player untouched.
  let clock = PlaybackClock()
  /// The last line that has started by the current position. Updated only when the line changes.
  @Published private(set) var activeLineIndex = 0
  var activeSpeaker: String {
    guard display.postId != nil, transcript.indices.contains(activeLineIndex) else { return "" }
    return transcript[activeLineIndex].speaker
  }
  var activeSpeakerInitial: String { String(activeSpeaker.prefix(1)).uppercased() }
  var rateLabel: String { Self.format(rate: rate) }

  /// 1.0x, 1.25x, 1.5x, 2.0x: whole numbers keep one decimal.
  static func format(rate: Double) -> String {
    rate == rate.rounded() ? String(format: "%.1fx", rate) : "\(rate)x"
  }

  static func format(milliseconds: Int) -> String {
    let total = max(0, milliseconds / 1_000)
    return String(format: "%02d:%02d", total / 60, total % 60)
  }

  /// Tapping a block starts playback from that line; a paused player resumes.
  func selectLine(_ line: TranscriptLine) async {
    guard display.controlsEnabled else { return }
    await seeker?.seek(toMilliseconds: line.startMs)
    if display.isPaused { await resumer.resumePlayback() }
    await refresh()
  }

  var hasPreviousLine: Bool { activeLineIndex > 0 }
  var hasNextLine: Bool { activeLineIndex < transcript.count - 1 }

  /// 上一段 / 下一段: jump between the post body and its comment blocks.
  func previousLine() async {
    guard hasPreviousLine else { return }
    await selectLine(transcript[activeLineIndex - 1])
  }

  func nextLine() async {
    guard hasNextLine else { return }
    await selectLine(transcript[activeLineIndex + 1])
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
  private let seeker: (any PlaybackSeeking)?
  private let epochMsProvider: @Sendable () -> Int64

  init(
    controller: any PlaybackControlling, resumer: any PlaybackResuming,
    seeker: (any PlaybackSeeking)? = nil,
    epochMsProvider: @escaping @Sendable () -> Int64,
    preferences: DirectorPreferences = DirectorPreferences()
  ) {
    self.controller = controller
    self.resumer = resumer
    self.seeker = seeker
    self.epochMsProvider = epochMsProvider
    self.preferences = preferences
  }

  func refresh() async {
    let previousPostId = display.postId
    let next = NowPlayingDisplay(state: await controller.currentState())
    if let postId = next.postId {
      await syncTranscriptIfAvailable(forPostId: postId)
    }
    // `display` carries a stale position: read it from `clock`. Assigning only on a real change keeps
    // the half-second refresh from redrawing every screen that observes this model.
    if clock.elapsedMs != next.elapsedMs { clock.elapsedMs = next.elapsedMs }
    let line = transcript.last { $0.startMs <= next.elapsedMs }?.id ?? 0
    if line != activeLineIndex { activeLineIndex = line }
    if !next.isEqualIgnoringElapsed(to: display) { display = next }
    if let postId = display.postId, postId != previousPostId {
      isFavorite = await favoriteStatus(postId)
    }
  }

  private func syncTranscriptIfAvailable(forPostId postId: String) async {
    let entries = await controller.transcriptEntries(forPostId: postId)
    guard !entries.isEmpty else { return }
    let mapped = entries.map(Self.mapTranscriptLine)
    if mapped != transcript {
      transcript = mapped
      let computedDuration = entries.map { $0.startMs + $0.durationMs }.max() ?? 0
      totalDurationMs = max(computedDuration, 1_000)
    }
  }

  private static func mapTranscriptLine(_ entry: PlaybackTranscriptEntry) -> TranscriptLine {
    let role: TranscriptLine.Role =
      switch entry.role {
      case .postBody: .postBody
      case .host: .host
      case .commenter: .commenter
      case .reply: .reply
      case .imageOnly: .imageOnly
      }
    return TranscriptLine(
      id: entry.id,
      speaker: entry.speaker,
      text: entry.text,
      role: role,
      startMs: entry.startMs,
      sourceText: entry.sourceText
    )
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

  func setRate(_ value: Double) async {
    rate = value
    await resumer.setPlaybackRate(value)
  }

  func setLockScreenPrivacy(_ isEnabled: Bool) async {
    isLockScreenPrivate = isEnabled
    await controller.setLockScreenPrivacyEnabled(isEnabled)
  }

  func applyRemoteDirectorPreferences(_ next: DirectorPreferences) {
    guard preferences != next else { return }
    preferences = next
  }

  /// Closed enumerations and switches only; a change restarts the current post with the new preferences.
  func update(preferences next: DirectorPreferences) async {
    preferences = next
    await onPreferencesUpdated(next)
    guard let postId = display.postId, display.controlsEnabled else { return }
    try? await controller.startPlayback(postId: postId, preferences: next)
    await refresh()
  }
}

extension PlaybackEngine: PlaybackResuming, PlaybackSeeking {}
