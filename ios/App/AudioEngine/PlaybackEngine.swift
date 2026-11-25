import Foundation
import SharedKit

/// Complete actor-isolated WBS-B2 audio playback, verification, mixing, and offline fallback engine.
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
  let offlineCoordinator: OfflineFallbackCoordinator
  let privacyGuard: LockScreenPrivacyGuard
  let bookmarkStore: (any BookmarkPersisting)?
  private let networkMonitor: any NetworkStatusMonitoring
  let clock: any AudioClock
  private let utteranceExecutor: PlaybackUtteranceExecutor
  let remotePostLoader: (@Sendable (String) async throws -> CanonicalPost?)?

  var session = PlaybackSessionModel()
  var timeline = PlaybackTimelineTracker()
  var languagePrefs = LanguagePreferences()
  var candidateOfflinePostIds: [String] = []
  var playbackRate = 1.0
  var isLockScreenPrivacyEnabled = false
  var activeGeneration: UInt64 = 0
  var lastPublishedState: PlaybackSessionState = .idle
  var transportMonitor: Task<Void, Never>?

  public init(
    postStore: any EncryptedPostStoring,
    sseClient: SseStreamingOrchestrationClient,
    integrityGate: IntegrityAssertionGate,
    audioCache: EncryptedAudioCacheStore? = nil,
    mixer: AudioMixerPipeline,
    offlineCoordinator: OfflineFallbackCoordinator,
    privacyGuard: LockScreenPrivacyGuard,
    bookmarkStore: (any BookmarkPersisting)? = nil,
    networkMonitor: any NetworkStatusMonitoring = SystemNetworkStatusMonitor(),
    clock: any AudioClock = SystemAudioClock(),
    config: AudioRuntimeConfig = AudioRuntimeConfig(),
    remotePostLoader: (@Sendable (String) async throws -> CanonicalPost?)? = nil
  ) {
    self.postStore = postStore
    self.sseClient = sseClient
    self.integrityGate = integrityGate
    self.mixer = mixer
    self.offlineCoordinator = offlineCoordinator
    self.privacyGuard = privacyGuard
    self.bookmarkStore = bookmarkStore
    self.networkMonitor = networkMonitor
    self.clock = clock
    self.remotePostLoader = remotePostLoader
    self.utteranceExecutor = PlaybackUtteranceExecutor(
      integrityGate: integrityGate,
      audioCache: audioCache,
      mixer: mixer,
      clock: clock
    )
    _ = config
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

  public func enqueueOfflineCandidatePosts(_ postIds: [String]) {
    candidateOfflinePostIds = postIds
  }

  public func setPlaybackRate(_ rate: Double) async {
    playbackRate = min(3.0, max(0.5, rate))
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
    // A pause tapped after `preparePlayback` but before this start is the listener's intent.
    let keepsPreparedPause =
      session.postId == postId && session.intent == .paused && session.phase == .idle
    let generation = await beginSession(
      postId: postId, intent: keepsPreparedPause ? .paused : .playing)
    guard await networkMonitor.isConnected() else {
      try await runOfflineFallback(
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
    session.phase = .streaming
    await mixer.setPlaybackRate(playbackRate)
    await publishNowPlayingMetadata()
    do {
      try await streamAndVerifyPost(post: post, preferences: preferences, generation: generation)
      if generation == activeGeneration, session.phase == .streaming { session.phase = .finished }
    } catch let err as AudioEngineError {
      guard generation == activeGeneration else { return }
      try await handleStreamFailure(err, postId: postId, generation: generation)
    } catch is CancellationError {
      return
    }
  }

  /// Stops whatever was playing and opens a new generation for `postId`.
  func beginSession(postId: String, intent: PlaybackTransportIntent) async -> UInt64 {
    activeGeneration &+= 1
    let generation = activeGeneration
    session.begin(postId: postId, intent: intent)
    await mixer.stopRendering()
    await offlineCoordinator.stopSpeaking()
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

  private func streamAndVerifyPost(
    post: CanonicalPost, preferences: DirectorPreferences, generation: UInt64
  ) async throws {
    let activeMixer = mixer
    let stream = sseClient.streamOrchestration(
      post: post, languagePrefs: languagePrefs, directorPrefs: preferences,
      onTuningWaitEarconRequired: { await activeMixer.playEarcon(.tuningWait) }
    )
    for try await item in stream {
      guard generation == activeGeneration, !Task.isCancelled else { return }
      try await handleStreamEvent(item.event, postId: post.postId, generation: generation)
    }
  }

  private func handleStreamEvent(_ event: SseStreamEvent, postId: String, generation: UInt64)
    async throws
  {
    switch event {
    case .sessionMeta(let meta):
      timeline.applySessionMeta(meta)
    case .videoChapterDirective:
      break
    case .chapterOpen(let chapter):
      let trackEndMs = await mixer.transportSnapshot().scheduledEndMs
      guard generation == activeGeneration else { return }
      if timeline.recordChapterOpen(chapter, trackEndMs: trackEndMs) {
        await mixer.playEarcon(chapter.earconCue.localEarcon)
      }
    case .utteranceReady(let utt):
      try await renderUtterance(utt, postId: postId, generation: generation)
    case .meteringCheckpoint(let ckpt):
      timeline.applyCheckpoint(ckpt)
    case .quotaExhaustedHandover(let handover):
      try await handleQuotaHandover(handover, postId: postId, generation: generation)
    }
  }

  private func renderUtterance(_ utt: UtteranceReadyEvent, postId: String, generation: UInt64)
    async throws
  {
    let outcome = try await utteranceExecutor.verifyFetchAndRender(utterance: utt, postId: postId)
    guard generation == activeGeneration else { return }
    if outcome.usedHedgedSecondary { timeline.isUsingHedgedSecondary = true }
    timeline.recordUtterance(utt, span: outcome.span)
    await sseClient.acknowledgeUtterance(seq: utt.utteranceSeq)
    await publishNowPlayingMetadata()
  }

  private func handleStreamFailure(_ error: AudioEngineError, postId: String, generation: UInt64)
    async throws
  {
    if case .integrityViolation(_, let unitId) = error {
      await mixer.stopRendering()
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
    try await runOfflineFallback(
      startingPostId: postId, reason: .serverAllRoutesUnavailable, generation: generation)
  }
}
