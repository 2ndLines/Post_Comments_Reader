import Foundation
import SharedKit

/// Complete actor-isolated WBS-B2 audio playback, verification, mixing, and offline fallback engine.
public actor PlaybackEngine: PlaybackControlling {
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

  var state: PlaybackSessionState = .idle
  var timeline = PlaybackTimelineTracker()
  var languagePrefs = LanguagePreferences()
  var candidateOfflinePostIds: [String] = []
  var playbackRate = 1.0
  var isLockScreenPrivacyEnabled = false
  var activeGeneration: UInt64 = 0
  var isStreamingActive = false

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

  public func currentState() async -> PlaybackSessionState {
    let nowMs = await clock.nowEpochMs()
    let elapsed = timeline.liveElapsedMs(nowEpochMs: nowMs, playbackRate: playbackRate)
    if !isStreamingActive, timeline.clockAnchorEpochMs != nil, timeline.totalDurationMs > 0,
      elapsed >= timeline.totalDurationMs
    {
      timeline.currentChapterElapsedMs = timeline.totalDurationMs
      timeline.clockAnchorEpochMs = nil
      if let postId = timeline.activePostId {
        let chapterId = timeline.activeChapter?.chapterId ?? "ch_01"
        state = .paused(postId: postId, chapterId: chapterId, elapsedMs: timeline.totalDurationMs)
        return state
      }
    }
    return timeline.resolvedState(current: state, nowEpochMs: nowMs, playbackRate: playbackRate)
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
    let nowMs = await clock.nowEpochMs()
    timeline.bankElapsed(
      nowEpochMs: nowMs, playbackRate: playbackRate, keepRunning: timeline.clockAnchorEpochMs != nil
    )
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
    activeGeneration &+= 1
    let generation = activeGeneration
    let pausedDuringStart = pauseRequestedBeforeStart(postId: postId)
    await mixer.stopRendering()
    await offlineCoordinator.stopSpeaking()
    state = .buffering(postId: postId)
    if let pausedDuringStart {
      state = pausedDuringStart
      await mixer.pauseRendering()
    }
    guard await networkMonitor.isConnected() else {
      try await runOfflineFallback(startingPostId: postId, reason: .clientNetworkDisconnected)
      return
    }
    let post = try await resolveLocalOrRemotePost(postId: postId)
    guard generation == activeGeneration else { return }
    let nowMs = await clock.nowEpochMs()
    try await postStore.savePost(post, nowEpochMs: nowMs)
    timeline.resetForPost(post)
    await mixer.setPlaybackRate(playbackRate)
    await publishNowPlayingMetadata()
    isStreamingActive = true
    defer {
      if generation == activeGeneration { isStreamingActive = false }
    }
    do {
      try await streamAndVerifyPost(post: post, preferences: preferences, generation: generation)
    } catch let err as AudioEngineError {
      guard generation == activeGeneration else { return }
      isStreamingActive = false
      try await handleStreamFailure(err, postId: postId)
    } catch is CancellationError {
      return
    }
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

  public func pausePlayback() async {
    let nowMs = await clock.nowEpochMs()
    let paused = timeline.applyPause(current: state, nowEpochMs: nowMs, playbackRate: playbackRate)
    if paused != state {
      await mixer.pauseRendering()
      await offlineCoordinator.stopSpeaking()
      state = paused
    }
    await publishNowPlayingMetadata()
  }

  public func resumePlayback() async {
    let nowMs = await clock.nowEpochMs()
    if case .paused(let postId, let chapterId, let elapsedMs) = state,
      timeline.totalDurationMs > 0, elapsedMs >= timeline.totalDurationMs
    {
      state = .paused(postId: postId, chapterId: chapterId, elapsedMs: 0)
    }
    let resumed = timeline.applyResume(current: state, nowEpochMs: nowMs)
    guard resumed != state else { return }
    await mixer.resumeRendering()
    state = resumed
    await publishNowPlayingMetadata()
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
      try await handleStreamEvent(item.event, postId: post.postId)
    }
  }

  private func handleStreamEvent(_ event: SseStreamEvent, postId: String) async throws {
    switch event {
    case .sessionMeta(let meta):
      timeline.applySessionMeta(meta)
    case .videoChapterDirective:
      break
    case .chapterOpen(let chapter):
      if timeline.recordChapterOpen(chapter) {
        await mixer.playEarcon(chapter.earconCue.localEarcon)
      }
    case .utteranceReady(let utt):
      if try await utteranceExecutor.verifyFetchAndRender(utterance: utt, postId: postId) {
        timeline.isUsingHedgedSecondary = true
      }
      await sseClient.acknowledgeUtterance(seq: utt.utteranceSeq)
      let nowMs = await clock.nowEpochMs()
      timeline.recordUtterance(utt, nowEpochMs: nowMs)
      state = timeline.nextPlayingState(current: state)
      await publishNowPlayingMetadata()
    case .meteringCheckpoint(let ckpt):
      timeline.applyCheckpoint(ckpt)
    case .quotaExhaustedHandover(let handover):
      try await handleQuotaHandover(handover, postId: postId)
    }
  }

  private func handleQuotaHandover(_ handover: QuotaExhaustedHandoverEvent, postId: String)
    async throws
  {
    timeline.remainingQuotaMs = handover.remainingQuotaMs
    try await offlineCoordinator.executeQuotaExhaustedHandover(
      postId: postId, handoverUnits: handover.handoverUnits,
      targetLanguage: languagePrefs.targetLang, playbackRate: playbackRate
    )
    state = .playingLocalOfflineFallback(postId: postId, reason: .midPostQuotaExhaustedHandover)
    await publishNowPlayingMetadata()
  }

  private func handleStreamFailure(_ error: AudioEngineError, postId: String) async throws {
    if case .integrityViolation(let badPostId, let unitId) = error {
      await mixer.stopRendering()
      timeline.clockAnchorEpochMs = nil
      state = .haltedIntegrityViolation(postId: badPostId, unitId: unitId)
      throw error
    }
    if PlaybackTimelineTracker.isNonFallbackError(error) {
      throw error
    }
    try await runOfflineFallback(startingPostId: postId, reason: .serverAllRoutesUnavailable)
  }
}
