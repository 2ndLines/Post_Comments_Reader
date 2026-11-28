import Foundation
import SharedKit

/// Complete actor-isolated WBS-B2 audio playback, verification, mixing, and cloud / local route engine.
///
/// Transport truth has exactly two owners: `session` (the listener's intent, the stream phase and
/// the source mode) and the render backend (what is audible and where the playhead is). The public
/// `PlaybackSessionState` is always derived from both, never stored, and every command re-checks
/// `activeGeneration` after each suspension point so an older start cannot overwrite a newer one.
public actor PlaybackEngine: PlaybackControlling {
  static let transportMonitorIntervalMs = 500

  let postStore: any EncryptedPostStoring
  let sseClient: SseStreamingOrchestrationClient
  private let integrityGate: IntegrityAssertionGate
  let mixer: AudioMixerPipeline
  let localReading: LocalReadingCoordinator
  let privacyGuard: LockScreenPrivacyGuard
  let bookmarkStore: (any BookmarkPersisting)?
  let positionStore: (any PlaybackPositionPersisting)?
  private let networkMonitor: any NetworkStatusMonitoring
  let clock: any AudioClock
  let config: AudioRuntimeConfig
  let utteranceExecutor: PlaybackUtteranceExecutor
  let remotePostLoader: (@Sendable (String) async throws -> CanonicalPost?)?

  var session = PlaybackSessionModel()
  var timeline = PlaybackTimelineTracker()
  var languagePrefs = LanguagePreferences()
  var activeDirectorPreferences = DirectorPreferences()
  var candidateLocalPostIds: [String] = []
  var playbackRate = 1.0
  var isLockScreenPrivacyEnabled = false
  var activeGeneration: UInt64 = 0
  var lastPublishedState: PlaybackSessionState = .idle
  var transportMonitor: Task<Void, Never>?
  var pendingRender: [PendingRenderItem] = []
  var renderedUtterances: [RenderedUtteranceRecord] = []
  var pumpingGeneration: UInt64?
  var lastPersistedPlayback: PlaybackPositionRecord?
  /// Bumped per post session (not per jump): verified audio arriving for an older one is dropped.
  var sessionEpoch: UInt64 = 0
  var verifiedBySeq: [Int: VerifiedUtteranceAudio] = [:]
  var chapterCuesBeforeSeq: [Int: [ChapterOpenEvent]] = [:]
  var arrivedChapterCues: [ChapterOpenEvent] = []
  var trackFeed = TrackFeedCursor()
  var streamTask: Task<Void, Error>?
  var slidingWindow = SlidingWindowCoordinatorState()
  var pauseAbortTimerTask: Task<Void, Never>?
  public internal(set) var pauseAbortedStreamCount = 0

  public init(
    postStore: any EncryptedPostStoring,
    sseClient: SseStreamingOrchestrationClient,
    integrityGate: IntegrityAssertionGate,
    audioCache: EncryptedAudioCacheStore? = nil,
    mixer: AudioMixerPipeline,
    localReading: LocalReadingCoordinator,
    privacyGuard: LockScreenPrivacyGuard,
    bookmarkStore: (any BookmarkPersisting)? = nil,
    positionStore: (any PlaybackPositionPersisting)? = nil,
    networkMonitor: any NetworkStatusMonitoring = SystemNetworkStatusMonitor(),
    clock: any AudioClock = SystemAudioClock(),
    config: AudioRuntimeConfig = AudioRuntimeConfig(),
    remotePostLoader: (@Sendable (String) async throws -> CanonicalPost?)? = nil
  ) {
    self.postStore = postStore
    self.sseClient = sseClient
    self.integrityGate = integrityGate
    self.mixer = mixer
    self.localReading = localReading
    self.privacyGuard = privacyGuard
    self.bookmarkStore = bookmarkStore
    self.positionStore = positionStore
    self.networkMonitor = networkMonitor
    self.clock = clock
    self.config = config
    self.remotePostLoader = remotePostLoader
    self.utteranceExecutor = PlaybackUtteranceExecutor(
      integrityGate: integrityGate,
      audioCache: audioCache,
      mixer: mixer,
      clock: clock
    )
  }

  public func configureLanguagePreferences(_ prefs: LanguagePreferences) { languagePrefs = prefs }

  public func setPerPostOverride(_ overrideMode: PerPostOverride) {
    languagePrefs = LanguagePreferences(
      targetLang: languagePrefs.targetLang,
      passthroughLangs: languagePrefs.passthroughLangs,
      perPostOverride: overrideMode
    )
  }

  public func currentLanguagePreferences() -> LanguagePreferences { languagePrefs }

  public func enqueueLocalCandidatePosts(_ postIds: [String]) {
    candidateLocalPostIds = postIds
  }

  public func setPlaybackRate(_ rate: Double) async {
    playbackRate = rate.isFinite ? min(2.0, max(0.75, rate)) : 1.0
    await mixer.setPlaybackRate(playbackRate)
    await publishNowPlayingMetadata()
  }

  public func currentTranscriptCards() async -> [TranscriptCardEntry] {
    await sseClient.transcriptCards()
  }

  public func bookmarksForPost(postId: String) async throws -> [PlaybackBookmark] {
    try await bookmarkStore?.loadBookmarks(postId: postId) ?? []
  }

  public func metricsSnapshot() async -> AudioEngineMetricsSnapshot {
    timeline.makeMetricsSnapshot(
      shaFailCount: await integrityGate.clientSha256VerifyFailTotal,
      lastFailoverMs: await mixer.lastFailoverSwitchDurationMs,
      bufferedMs: await mixer.bufferedDurationMs
    )
  }

  public func startPlayback(postId: String, preferences: DirectorPreferences) async throws {
    try await startPlayback(postId: postId, preferences: preferences, startUnitId: nil)
  }

  /// With a start unit and the same cloud post already streaming or streamed, the session moves
  /// there (`moveTrack`); otherwise the post starts from scratch at `startUnitId`.
  public func startPlayback(
    postId: String, preferences: DirectorPreferences, startUnitId: String?
  ) async throws {
    if let startUnitId, canMoveTrack(withinPostId: postId) {
      return try await moveTrack(toUnitId: startUnitId, preferences: preferences)
    }
    // A pause tapped after `preparePlayback` but before this start is the listener's intent.
    let keepsPreparedPause =
      session.postId == postId && session.intent == .paused && session.phase == .idle
    let generation = await beginSession(
      postId: postId, intent: keepsPreparedPause ? .paused : .playing)
    trackFeed = TrackFeedCursor(anchorUnitId: startUnitId)
    guard await networkMonitor.isConnected() else {
      try await runLocalQueueReading(
        startingPostId: postId, reason: .clientNetworkDisconnected, generation: generation)
      return
    }
    let post: CanonicalPost
    do {
      post = try await resolveLocalOrRemotePost(postId: postId)
    } catch {
      if generation == activeGeneration { session.phase = .failed }
      throw error
    }
    guard generation == activeGeneration else { return }
    try await postStore.savePost(post, nowEpochMs: await clock.nowEpochMs())
    guard generation == activeGeneration else { return }
    timeline.resetForPost(post)
    activeDirectorPreferences = preferences
    await persistCurrentSubtitleIfChanged(explicitUnitId: startUnitId)
    session.phase = .streaming
    if session.intent == .paused { startPauseAbortTimer(generation: generation) }
    await mixer.setPlaybackRate(playbackRate)
    await publishNowPlayingMetadata()
    try await runCloudStream(
      post: post, preferences: preferences, startUnitId: startUnitId, continuesSession: false,
      generation: generation)
  }

  /// Stops whatever was playing and opens a new generation for `postId`.
  func beginSession(postId: String, intent: PlaybackTransportIntent) async -> UInt64 {
    activeGeneration &+= 1
    let generation = activeGeneration
    session.begin(postId: postId, intent: intent)
    resetSlidingWindowForNewSession()
    streamTask?.cancel()
    streamTask = nil
    sessionEpoch &+= 1
    resetVerifiedAudio()
    clearRenderQueue()
    await mixer.stopRendering()
    await localReading.cancel()
    if intent == .paused { await mixer.pauseRendering() }
    startTransportMonitor(generation: generation)
    return generation
  }

  func resolveLocalOrRemotePost(postId: String) async throws -> CanonicalPost {
    if let cached = try? await postStore.loadPost(postId: postId) {
      return cached
    }
    if let fetched = try await remotePostLoader?(postId) {
      return fetched
    }
    throw AudioEngineError.postNotFoundLocally(postId: postId)
  }

  public func setLockScreenPrivacyEnabled(_ isEnabled: Bool) async {
    isLockScreenPrivacyEnabled = isEnabled
    await publishNowPlayingMetadata()
  }

  func handleStreamFailure(_ error: AudioEngineError, postId: String, generation: UInt64)
    async throws
  {
    if case .integrityViolation(_, let unitId) = error {
      await mixer.stopRendering()
      await mixer.releaseAudioSession()
      session.haltedUnitId = unitId
      await publishNowPlayingMetadata()
      throw error
    }
    if PlaybackTimelineTracker.isNonFallbackError(error) {
      // Audio already scheduled keeps playing; once it drains, resuming restarts the stream.
      session.phase = .failed
      await publishNowPlayingMetadata()
      throw error
    }
    try await runLocalQueueReading(
      startingPostId: postId, reason: .serverAllRoutesUnavailable, generation: generation)
  }
}
