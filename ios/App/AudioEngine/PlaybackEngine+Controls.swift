import Foundation
import SharedKit

extension PlaybackEngine {
  public func preparePlayback(postId: String) async {
    let generation = await beginSession(postId: postId, intent: .playing)
    guard let post = try? await resolveLocalOrRemotePost(postId: postId),
      generation == activeGeneration
    else { return }
    try? await postStore.savePost(post, nowEpochMs: await clock.nowEpochMs())
    guard generation == activeGeneration else { return }
    timeline.resetForPost(post)
    await publishNowPlayingMetadata()
  }

  /// Reads the backend, folds system facts (suspension, end of track) into intent, and derives the
  /// public state. Publishes to the lock screen whenever the derived state changes.
  public func currentState() async -> PlaybackSessionState {
    await pumpRendering(generation: activeGeneration)
    let snapshot = await refreshTransport()
    let state = session.resolvedState(
      snapshot: snapshot, chapterId: timeline.activeChapterId,
      isHedged: timeline.isUsingHedgedSecondary)
    if !state.isEqualIgnoringElapsed(to: lastPublishedState) {
      lastPublishedState = state
      await publishNowPlayingMetadata(snapshot: snapshot)
    }
    return state
  }

  @discardableResult
  func refreshTransport() async -> RenderTransportSnapshot {
    let snapshot = await mixer.transportSnapshot()
    if session.mode == .cloud { timeline.apply(snapshot) }
    switch session.reconcile(with: snapshot, hasQueuedAudio: !pendingRender.isEmpty) {
    case .unchanged, .suspended:
      // A suspended backend already holds its track and refuses to start until resumed; no
      // listener pause is recorded, so the interruption's `shouldResume` can still apply.
      return snapshot
    case .finished:
      // Make the hold explicit so audio arriving later cannot slip out, and let the app we
      // interrupted (music, another podcast) resume.
      await mixer.pauseRendering()
      await mixer.releaseAudioSession()
      return snapshot
    case .resumeAfterInterruption:
      await mixer.resumeRendering()
      let resumed = await mixer.transportSnapshot()
      timeline.apply(resumed)
      await publishNowPlayingMetadata(snapshot: resumed)
      return resumed
    }
  }

  public func pausePlayback() async {
    await refreshTransport()
    guard session.postId != nil, session.haltedUnitId == nil else { return }
    if session.intent == .paused, session.isPausedBySystem {
      // Pausing during an interruption makes the pause the listener's: it must not end by itself.
      session.setListenerIntent(.paused)
      await mixer.pauseRendering()
      return
    }
    guard session.intent == .playing else { return }
    session.setListenerIntent(.paused)
    if case .offline = session.mode {
      await offlineCoordinator.pauseSpeaking()
    }
    await mixer.pauseRendering()
    await publishNowPlayingMetadata()
  }

  /// Whether a post is loaded and held by the listener (or by the system on their behalf).
  public func isListenerPaused() async -> Bool {
    await refreshTransport()
    return session.postId != nil && session.intent == .paused
  }

  /// The stream failed and nothing is left to play: only starting the post again can help.
  /// `PlaybackSessionState` (a shared contract) has no failure case, so screens ask for this.
  public func playbackNeedsRetry() async -> Bool {
    let snapshot = await refreshTransport()
    guard session.mode == .cloud, session.phase == .failed else { return false }
    if case .restartStream = session.resumeAction(
      snapshot: snapshot, hasQueuedAudio: !pendingRender.isEmpty)
    {
      return true
    }
    return false
  }

  public func resumePlayback() async {
    _ = await resumeOrRequestRestart()
  }

  @discardableResult
  public func togglePlayPause() async -> PlaybackToggleOutcome {
    await refreshTransport()
    guard session.postId != nil, session.haltedUnitId == nil else { return .ignored }
    if session.intent == .playing {
      await pausePlayback()
      return .paused
    }
    return await resumeOrRequestRestart()
  }

  private func resumeOrRequestRestart() async -> PlaybackToggleOutcome {
    let snapshot = await refreshTransport()
    switch session.resumeAction(snapshot: snapshot, hasQueuedAudio: !pendingRender.isEmpty) {
    case .none:
      return .ignored
    case .restartStream(let postId):
      return .restartRequired(postId: postId)
    case .continueLocalReading:
      session.setListenerIntent(.playing)
      await offlineCoordinator.continueSpeaking()
    case .replayFromStart:
      session.setListenerIntent(.playing)
      await restoreReleasedSpeech(near: 0, generation: activeGeneration)
      await mixer.seekRendering(toMilliseconds: 0)
      await mixer.resumeRendering()
    case .continueTrack:
      session.setListenerIntent(.playing)
      await mixer.resumeRendering()
    }
    await publishNowPlayingMetadata()
    return .resumed
  }

  public func seek(toMilliseconds positionMs: Int) async {
    guard session.mode == .cloud, session.haltedUnitId == nil, session.postId != nil else { return }
    let generation = activeGeneration
    // Decode up to the target if it lies beyond the preload window, then bring back any speech
    // released behind the playhead before moving there.
    await pumpRendering(generation: generation, coveringMs: max(0, positionMs))
    let snapshot = await refreshTransport()
    let targetMs = min(max(0, positionMs), max(snapshot.scheduledEndMs, 0))
    await restoreReleasedSpeech(near: targetMs, generation: generation)
    await mixer.seekRendering(toMilliseconds: targetMs)
    await pumpRendering(generation: generation)
    await refreshTransport()
    await publishNowPlayingMetadata()
  }

  public func handleRemoteNextChapter() async {
    await refreshTransport()
    guard session.mode == .cloud, let targetMs = timeline.nextChapterStartMs else { return }
    // The chapter's cue sits at the start of its lead-in on the track, so landing there plays it.
    await seek(toMilliseconds: targetMs)
  }

  public func handleRemotePreviousOrRewind(prevGuardSec: Double, rewindStepSec: Double) async {
    await refreshTransport()
    guard session.mode == .cloud else { return }
    let target = timeline.previousOrRewindTarget(
      prevGuardMs: Int(prevGuardSec * 1000.0), rewindStepMs: Int(rewindStepSec * 1000.0))
    await seek(toMilliseconds: target.targetMs)
  }

  public func transcriptEntries(forPostId postId: String) async -> [PlaybackTranscriptEntry] {
    let cards = timeline.activePostId == postId ? await sseClient.transcriptCards() : []
    let timings = timeline.activePostId == postId ? transcriptTimings() : []
    let post = try? await postStore.loadPost(postId: postId)
    return PlaybackEngineTranscriptMapper.buildEntries(cards: cards, timings: timings, post: post)
  }

  public func currentChapterTitle() async -> String? {
    let chapters = timeline.chapters
    if let commentChapter = chapters.first(where: { $0.chapterIndex > 0 && !$0.title.isEmpty }) {
      return commentChapter.title
    }
    if let active = timeline.activeChapter, !active.title.isEmpty {
      return active.title
    }
    return nil
  }

  public func currentPostSourceDomain() async -> String? {
    timeline.activeSourceDomain.isEmpty ? nil : timeline.activeSourceDomain
  }

  public func currentPostSourceLang() async -> String? {
    timeline.activeSourceLang
  }

  public func currentElapsedMs() async -> Int? {
    guard timeline.activePostId != nil else { return nil }
    await refreshTransport()
    return timeline.positionMs
  }

  func publishNowPlayingMetadata(snapshot: RenderTransportSnapshot? = nil) async {
    let current: RenderTransportSnapshot
    if let snapshot { current = snapshot } else { current = await mixer.transportSnapshot() }
    let audibleRate = session.isAudible(snapshot: current) ? playbackRate : 0
    let source = timeline.buildNowPlayingSource(audibleRate: audibleRate)
    await privacyGuard.publish(source: source, isPrivacyEnabled: isLockScreenPrivacyEnabled)
  }

  /// Keeps reconciling while the app is in the background (no UI polling), so an interruption or
  /// the end of the track reaches the lock screen promptly.
  func startTransportMonitor(generation: UInt64) {
    transportMonitor?.cancel()
    let intervalMs = Self.transportMonitorIntervalMs
    transportMonitor = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: UInt64(intervalMs) * 1_000_000)
        guard let self, await self.isCurrent(generation: generation) else { return }
        _ = await self.currentState()
      }
    }
  }

  func isCurrent(generation: UInt64) -> Bool { generation == activeGeneration }

  public func addBookmarkAtCurrentPosition(nowEpochMs: Int64) async throws {
    await refreshTransport()
    guard let postId = timeline.activePostId else { return }
    let bookmark = PlaybackBookmark(
      bookmarkId: UUID().uuidString, postId: postId, unitId: timeline.activeUnitId,
      chapterId: timeline.activeChapterId, offsetMs: timeline.chapterElapsedMs,
      createdAtEpochMs: nowEpochMs
    )
    try await bookmarkStore?.saveBookmark(bookmark)
    await mixer.playEarcon(.bookmarkConfirm)
  }

  public func processNativeVideoTrack(_ buffer: PcmAudioBuffer, chapterId: String, unitId: String)
    async
  {
    await mixer.renderNativeTrackChapter(
      rawBuffer: buffer, chapterId: chapterId, utteranceId: unitId)
  }
}

extension PlaybackSessionState {
  /// Compares everything except the moving position, so playback ticks are not state changes.
  func isEqualIgnoringElapsed(to other: PlaybackSessionState) -> Bool {
    switch (self, other) {
    case (
      .playingCloudPrimary(let lhsPost, let lhsChapter, _),
      .playingCloudPrimary(let rhsPost, let rhsChapter, _)
    ),
      (
        .playingCloudHedgedSecondary(let lhsPost, let lhsChapter, _),
        .playingCloudHedgedSecondary(let rhsPost, let rhsChapter, _)
      ),
      (.paused(let lhsPost, let lhsChapter, _), .paused(let rhsPost, let rhsChapter, _)):
      return lhsPost == rhsPost && lhsChapter == rhsChapter
    default:
      return self == other
    }
  }
}
