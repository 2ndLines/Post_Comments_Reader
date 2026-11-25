import Combine
import Foundation
import SharedKit

@MainActor
final class NowPlayingViewModel: ObservableObject {
  static let previousGuardSec = 3.0
  static let rewindStepSec = 10.0
  static let rateChoices: [Double] = [1.0, 1.25, 1.5, 2.0]
  private static let supportedOriginalVoicePrefixes: Set<String> = [
    "zh", "en", "ja", "ko", "es", "fr", "de", "pt", "it", "ru", "id", "th", "vi", "ar",
  ]

  @Published private(set) var display = NowPlayingDisplay.idle
  @Published private(set) var rate = 1.0
  @Published private(set) var preferences: DirectorPreferences
  @Published private(set) var readingMode: ReadingMode = .auto
  @Published private(set) var isLockScreenPrivate = false
  @Published private(set) var errorMessage: String?
  /// The stream failed with nothing to play; the screen shows a retry hint instead of a spinner.
  @Published private(set) var isPlaybackFailed = false
  @Published private(set) var isTranslationShown = false
  @Published private(set) var isFavorite = false
  @Published private(set) var isProUser = false
  @Published private(set) var currentPlatformName = ""
  @Published private(set) var currentChapterTitle = ""
  @Published private(set) var currentSourceLang: String?
  @Published private(set) var currentSourceDomain = ""
  @Published private(set) var transcript: [TranscriptLine]
  @Published private(set) var totalDurationMs: Int

  var onToggleFavorite: (String, Bool) async -> Void = { _, _ in }
  var favoriteStatus: (String) async -> Bool = { _ in false }
  var onPreferencesUpdated: (DirectorPreferences) async -> Void = { _ in }
  var onReadingModeChanged: (ReadingMode) async -> Void = { _ in }
  var onRestartPlayback: ((String, DirectorPreferences) async -> Void)?
  /// Restarts synthesis at a tapped block whose audio isn't ready (post id, unit id, prefs).
  var onJumpToUnit: ((String, String, DirectorPreferences) async -> Void)?
  /// The tapped block waiting for its audio; it shows a loading mark until that arrives.
  @Published var pendingJumpUnitId: String?

  let clock = PlaybackClock()
  @Published private(set) var activeLineIndex = 0
  var activeSpeaker: String {
    guard display.postId != nil, transcript.indices.contains(activeLineIndex) else { return "" }
    return transcript[activeLineIndex].speaker
  }
  var activeSpeakerInitial: String {
    let source = activeSpeaker.isEmpty ? currentPlatformName : activeSpeaker
    return String(source.prefix(1)).uppercased()
  }
  var rateLabel: String { Self.format(rate: rate) }
  var canOpenOriginalPost: Bool { !PlatformName.isInternalSampleDomain(currentSourceDomain) }
  var isOriginalAudioDisabled: Bool {
    guard let lang = currentSourceLang?.trimmingCharacters(in: .whitespacesAndNewlines),
      !lang.isEmpty
    else { return false }
    let primary = lang.lowercased().split(separator: "-").first.map(String.init) ?? ""
    return !Self.supportedOriginalVoicePrefixes.contains(primary)
  }

  static func format(rate: Double) -> String {
    rate == rate.rounded() ? String(format: "%.1fx", rate) : "\(rate)x"
  }

  static func format(milliseconds: Int) -> String {
    let total = max(0, milliseconds / 1_000)
    return String(format: "%02d:%02d", total / 60, total % 60)
  }

  func selectLine(_ line: TranscriptLine) async {
    guard display.controlsEnabled else { return }
    guard line.isAudioReady else { return await jump(to: line) }
    pendingJumpUnitId = nil
    await seeker?.seek(toMilliseconds: line.startMs)
    if display.isPaused { await resumer.resumePlayback() }
    await refresh()
  }

  var hasPreviousLine: Bool { activeLineIndex > 0 }
  var hasNextLine: Bool { activeLineIndex < transcript.count - 1 }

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
    guard let postId = display.postId else { return }
    isFavorite.toggle()
    await onToggleFavorite(postId, isFavorite)
  }

  func updateSubscriptionTier(_ tier: SubscriptionTier) {
    isProUser = tier == .pro
    if !isProUser && preferences.densityTier == .deep {
      preferences = DirectorPreferences(
        mode: preferences.mode, densityTier: .standard, isOpMustRead: preferences.isOpMustRead,
        isPitfallBoostEnabled: preferences.isPitfallBoostEnabled,
        shouldFilterLowInfo: preferences.shouldFilterLowInfo)
    }
  }

  let controller: any PlaybackControlling
  private let resumer: any PlaybackResuming
  private let seeker: (any PlaybackSeeking)?
  private let epochMsProvider: @Sendable () -> Int64

  init(
    controller: any PlaybackControlling, resumer: any PlaybackResuming,
    seeker: (any PlaybackSeeking)? = nil,
    epochMsProvider: @escaping @Sendable () -> Int64,
    preferences: DirectorPreferences = DirectorPreferences(),
    initialTranscript: [TranscriptLine] = [],
    initialTotalDurationMs: Int = 0
  ) {
    self.controller = controller
    self.resumer = resumer
    self.seeker = seeker
    self.epochMsProvider = epochMsProvider
    self.preferences = preferences
    self.transcript = initialTranscript
    self.totalDurationMs = initialTotalDurationMs
  }

  func refresh() async {
    let previousPostId = display.postId
    let next = NowPlayingDisplay(state: await controller.currentState())
    if next.postId != previousPostId {
      transcript = []
      totalDurationMs = 0
      activeLineIndex = 0
      clock.elapsedMs = 0
      currentChapterTitle = ""
      currentSourceLang = nil
    }
    if let postId = next.postId {
      await syncPostMetadataAndTranscript(forPostId: postId)
    }
    let rawElapsed = await controller.currentElapsedMs() ?? next.elapsedMs
    let effectiveElapsed = totalDurationMs > 0 ? min(rawElapsed, totalDurationMs) : rawElapsed
    if clock.elapsedMs != effectiveElapsed { clock.elapsedMs = effectiveElapsed }
    let line = activeLineId(atElapsedMs: effectiveElapsed)
    if line != activeLineIndex { activeLineIndex = line }
    if !next.isEqualIgnoringElapsed(to: display) { display = next }
    let needsRetry = next.postId != nil ? await resumer.playbackNeedsRetry() : false
    if needsRetry != isPlaybackFailed { isPlaybackFailed = needsRetry }
    if let postId = display.postId, postId != previousPostId {
      isFavorite = await favoriteStatus(postId)
    }
  }

  func togglePlayPause() async {
    guard display.controlsEnabled else { return }
    if case .restartRequired(let postId) = await resumer.togglePlayPause() {
      await restartCurrentPost(postId: postId, prefs: preferences)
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

  func applyRemoteReadingMode(_ mode: ReadingMode) {
    guard readingMode != mode else { return }
    readingMode = mode
  }

  func setReadingMode(_ mode: ReadingMode) async {
    let effective: ReadingMode = (mode == .original && isOriginalAudioDisabled) ? .auto : mode
    guard readingMode != effective else { return }
    readingMode = effective
    await onReadingModeChanged(effective)
    if let postId = display.postId, display.controlsEnabled {
      await restartCurrentPost(postId: postId, prefs: preferences)
      await refresh()
    }
  }

  func applyRemoteDirectorPreferences(_ next: DirectorPreferences) {
    guard preferences != next else { return }
    preferences = next
  }

  func update(preferences next: DirectorPreferences) async {
    let gatedTier: DensityTier =
      (!isProUser && next.densityTier == .deep) ? .standard : next.densityTier
    let effective = DirectorPreferences(
      mode: next.mode, densityTier: gatedTier, isOpMustRead: next.isOpMustRead,
      isPitfallBoostEnabled: next.isPitfallBoostEnabled,
      shouldFilterLowInfo: next.shouldFilterLowInfo
    )
    preferences = effective
    await onPreferencesUpdated(effective)
    guard let postId = display.postId, display.controlsEnabled else { return }
    await restartCurrentPost(postId: postId, prefs: effective)
    await refresh()
  }

  private func restartCurrentPost(postId: String, prefs: DirectorPreferences) async {
    if let onRestartPlayback {
      await onRestartPlayback(postId, prefs)
    } else {
      try? await controller.startPlayback(postId: postId, preferences: prefs)
    }
  }

  private func syncPostMetadataAndTranscript(forPostId postId: String) async {
    if let domain = await controller.currentPostSourceDomain(), !domain.isEmpty {
      currentSourceDomain = domain
      currentPlatformName = PlatformName.display(for: domain)
    }
    if let chapterTitle = await controller.currentChapterTitle(), !chapterTitle.isEmpty {
      currentChapterTitle = chapterTitle
    }
    currentSourceLang = await controller.currentPostSourceLang()
    if isOriginalAudioDisabled && readingMode == .original {
      readingMode = .auto
    }
    let entries = await controller.transcriptEntries(forPostId: postId)
    guard !entries.isEmpty else { return }
    let mapped = entries.map(TranscriptLine.init(entry:))
    if mapped != transcript {
      transcript = mapped
      let computedDuration = entries.map { $0.startMs + $0.durationMs }.max() ?? 0
      totalDurationMs = max(computedDuration, 1_000)
    }
  }
}

extension PlaybackEngine: PlaybackResuming, PlaybackSeeking {}
