import Foundation
import SharedKit

/// Complete actor-isolated WBS-B2 audio playback, verification, mixing, and offline fallback engine.
public actor PlaybackEngine: PlaybackControlling {
  private let postStore: any EncryptedPostStoring
  private let sseClient: SseStreamingOrchestrationClient
  private let integrityGate: IntegrityAssertionGate
  private let mixer: AudioMixerPipeline
  private let offlineCoordinator: OfflineFallbackCoordinator
  private let privacyGuard: LockScreenPrivacyGuard
  private let bookmarkStore: (any BookmarkPersisting)?
  private let networkMonitor: any NetworkStatusMonitoring
  private let clock: any AudioClock
  private let utteranceExecutor: PlaybackUtteranceExecutor

  private var state: PlaybackSessionState = .idle
  private var timeline = PlaybackTimelineTracker()
  private var languagePrefs = LanguagePreferences()
  private var candidateOfflinePostIds: [String] = []
  private var playbackRate = 1.0
  private var isLockScreenPrivacyEnabled = false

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
    config: AudioRuntimeConfig = AudioRuntimeConfig()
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
    self.utteranceExecutor = PlaybackUtteranceExecutor(
      integrityGate: integrityGate,
      audioCache: audioCache,
      mixer: mixer,
      clock: clock
    )
    _ = config
  }

  public func currentState() -> PlaybackSessionState { state }
  public func configureLanguagePreferences(_ prefs: LanguagePreferences) { languagePrefs = prefs }
  public func enqueueOfflineCandidatePosts(_ postIds: [String]) {
    candidateOfflinePostIds = postIds
  }

  public func setPlaybackRate(_ rate: Double) async {
    playbackRate = min(3.0, max(0.5, rate))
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
    state = .buffering(postId: postId)
    guard await networkMonitor.isConnected() else {
      try await runOfflineFallback(startingPostId: postId, reason: .clientNetworkDisconnected)
      return
    }
    guard let post = try await postStore.loadPost(postId: postId) else {
      throw AudioEngineError.postNotFoundLocally(postId: postId)
    }
    let nowMs = await clock.nowEpochMs()
    try await postStore.savePost(post, nowEpochMs: nowMs)
    timeline.resetForPost(post)
    await publishNowPlayingMetadata()
    do {
      try await streamAndVerifyPost(post: post, preferences: preferences)
    } catch let err as AudioEngineError {
      try await handleStreamFailure(err, postId: postId)
    }
  }

  public func pausePlayback() async {
    let paused = timeline.applyPause(current: state)
    if paused != state {
      await mixer.pauseRendering()
      state = paused
    }
    await publishNowPlayingMetadata()
  }

  public func resumePlayback() async {
    let resumed = timeline.applyResume(current: state)
    guard resumed != state else { return }
    await mixer.resumeRendering()
    state = resumed
    await publishNowPlayingMetadata()
  }

  public func togglePlayPause() async {
    if case .paused = state { await resumePlayback() } else { await pausePlayback() }
  }

  public func handleRemoteNextChapter() async {
    guard timeline.chapters.indices.contains(timeline.currentChapterIndex + 1) else { return }
    timeline.currentChapterIndex += 1
    timeline.currentChapterElapsedMs = 0
    await mixer.playEarcon(.topicSwitch)
    state = timeline.nextPlayingState(current: state)
    await publishNowPlayingMetadata()
  }

  public func handleRemotePreviousOrRewind(prevGuardSec: Double, rewindStepSec: Double) async {
    let switchedChapter = timeline.applyPreviousOrRewind(
      prevGuardSec: prevGuardSec, rewindStepSec: rewindStepSec)
    if switchedChapter { await mixer.playEarcon(.topicSwitch) }
    state = timeline.nextPlayingState(current: state)
    await publishNowPlayingMetadata()
  }

  public func addBookmarkAtCurrentPosition(nowEpochMs: Int64) async throws {
    guard let postId = timeline.activePostId else { return }
    let bookmark = PlaybackBookmark(
      bookmarkId: UUID().uuidString,
      postId: postId,
      unitId: timeline.activeUnitId,
      chapterId: timeline.activeChapter?.chapterId ?? "ch_01",
      offsetMs: timeline.currentChapterElapsedMs,
      createdAtEpochMs: nowEpochMs
    )
    try await bookmarkStore?.saveBookmark(bookmark)
    await mixer.playEarcon(.bookmarkConfirm)
  }

  public func setLockScreenPrivacyEnabled(_ isEnabled: Bool) async {
    isLockScreenPrivacyEnabled = isEnabled
    await publishNowPlayingMetadata()
  }

  public func processNativeVideoTrack(_ buffer: PcmAudioBuffer, chapterId: String, unitId: String)
    async
  {
    await mixer.renderNativeTrackChapter(
      rawBuffer: buffer, chapterId: chapterId, utteranceId: unitId)
  }

  public func debugAdvanceChapterElapsedForTesting(elapsedMs: Int) {
    timeline.currentChapterElapsedMs = max(0, elapsedMs)
    state = timeline.nextPlayingState(current: state)
  }

  private func streamAndVerifyPost(post: CanonicalPost, preferences: DirectorPreferences)
    async throws
  {
    let activeMixer = mixer
    let stream = sseClient.streamOrchestration(
      post: post,
      languagePrefs: languagePrefs,
      directorPrefs: preferences,
      onTuningWaitEarconRequired: { await activeMixer.playEarcon(.tuningWait) }
    )
    for try await item in stream {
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
      if timeline.chapters.isEmpty { await mixer.playEarcon(chapter.earconCue.localEarcon) }
      timeline.recordChapterOpen(chapter)
    case .utteranceReady(let utt):
      if try await utteranceExecutor.verifyFetchAndRender(utterance: utt, postId: postId) {
        timeline.isUsingHedgedSecondary = true
      }
      await sseClient.acknowledgeUtterance(seq: utt.utteranceSeq)
      timeline.recordUtterance(utt)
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
      postId: postId,
      handoverUnits: handover.handoverUnits,
      targetLanguage: languagePrefs.targetLang,
      playbackRate: playbackRate
    )
    state = .playingLocalOfflineFallback(postId: postId, reason: .midPostQuotaExhaustedHandover)
    await publishNowPlayingMetadata()
  }

  private func handleStreamFailure(_ error: AudioEngineError, postId: String) async throws {
    if case .integrityViolation(let badPostId, let unitId) = error {
      await mixer.stopRendering()
      state = .haltedIntegrityViolation(postId: badPostId, unitId: unitId)
      throw error
    }
    if PlaybackTimelineTracker.isNonFallbackError(error) {
      throw error
    }
    try await runOfflineFallback(startingPostId: postId, reason: .serverAllRoutesUnavailable)
  }

  private func runOfflineFallback(startingPostId: String, reason: OfflineFallbackReason)
    async throws
  {
    let outcome = try await offlineCoordinator.executeOfflineQueueFallback(
      startingPostId: startingPostId,
      candidatePostIds: candidateOfflinePostIds,
      languagePrefs: languagePrefs,
      playbackRate: playbackRate,
      reason: reason
    )
    state = timeline.applyOfflineOutcome(outcome, reason: reason)
    await publishNowPlayingMetadata()
  }

  private func publishNowPlayingMetadata() async {
    let source = timeline.buildNowPlayingSource(playbackRate: playbackRate)
    await privacyGuard.publish(source: source, isPrivacyEnabled: isLockScreenPrivacyEnabled)
  }
}
