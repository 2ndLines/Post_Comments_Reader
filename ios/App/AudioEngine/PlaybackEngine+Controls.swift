import Foundation
import SharedKit

extension PlaybackEngine {
  public func preparePlayback(postId: String) async {
    activeGeneration &+= 1
    await mixer.stopRendering()
    await offlineCoordinator.stopSpeaking()
    state = .buffering(postId: postId)
    if let post = try? await resolveLocalOrRemotePost(postId: postId) {
      let nowMs = await clock.nowEpochMs()
      try? await postStore.savePost(post, nowEpochMs: nowMs)
      timeline.resetForPost(post)
      await publishNowPlayingMetadata()
    }
  }

  public func seek(toMilliseconds positionMs: Int) async {
    let nowMs = await clock.nowEpochMs()
    let isRunning = timeline.clockAnchorEpochMs != nil
    timeline.applySeek(toMilliseconds: positionMs, nowEpochMs: nowMs, isRunning: isRunning)
    state = timeline.nextPlayingState(current: state)
    await publishNowPlayingMetadata()
  }

  public func transcriptEntries(forPostId postId: String) async -> [PlaybackTranscriptEntry] {
    let cards = timeline.activePostId == postId ? await sseClient.transcriptCards() : []
    let timings = timeline.activePostId == postId ? timeline.utteranceTimings : []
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
    let nowMs = await clock.nowEpochMs()
    return timeline.liveElapsedMs(nowEpochMs: nowMs, playbackRate: playbackRate)
  }

  public func startOfflineReading(postId: String) async throws {
    activeGeneration &+= 1
    await mixer.stopRendering()
    await offlineCoordinator.stopSpeaking()
    state = .buffering(postId: postId)
    if let post = try? await resolveLocalOrRemotePost(postId: postId) {
      let nowMs = await clock.nowEpochMs()
      try? await postStore.savePost(post, nowEpochMs: nowMs)
      timeline.resetForPost(post)
    }
    try await runOfflineFallback(
      startingPostId: postId,
      reason: .midPostQuotaExhaustedHandover
    )
  }

  func runOfflineFallback(startingPostId: String, reason: OfflineFallbackReason)
    async throws
  {
    let outcome = try await offlineCoordinator.executeOfflineQueueFallback(
      startingPostId: startingPostId,
      candidatePostIds: candidateOfflinePostIds,
      languagePrefs: languagePrefs,
      playbackRate: playbackRate,
      reason: reason
    )
    let nowMs = await clock.nowEpochMs()
    state = timeline.applyOfflineOutcome(outcome, reason: reason, nowEpochMs: nowMs)
    await publishNowPlayingMetadata()
  }

  func publishNowPlayingMetadata() async {
    let source = timeline.buildNowPlayingSource(playbackRate: playbackRate)
    await privacyGuard.publish(source: source, isPrivacyEnabled: isLockScreenPrivacyEnabled)
  }

  /// A pause tapped between `preparePlayback` and `startPlayback` must survive the start's state reset.
  func pauseRequestedBeforeStart(postId: String) -> PlaybackSessionState? {
    guard case .paused(let pausedId, _, _) = state, pausedId == postId,
      timeline.utteranceTimings.isEmpty
    else { return nil }
    return state
  }

  public func togglePlayPause() async {
    if case .paused = state { await resumePlayback() } else { await pausePlayback() }
  }

  public func handleRemoteNextChapter() async {
    guard timeline.chapters.indices.contains(timeline.currentChapterIndex + 1) else { return }
    let nowMs = await clock.nowEpochMs()
    timeline.currentChapterIndex += 1
    timeline.currentChapterElapsedMs = 0
    if timeline.clockAnchorEpochMs != nil { timeline.clockAnchorEpochMs = nowMs }
    await mixer.playEarcon(.topicSwitch)
    state = timeline.nextPlayingState(current: state)
    await publishNowPlayingMetadata()
  }

  public func handleRemotePreviousOrRewind(prevGuardSec: Double, rewindStepSec: Double) async {
    let nowMs = await clock.nowEpochMs()
    let switchedChapter = timeline.applyPreviousOrRewind(
      prevGuardSec: prevGuardSec, rewindStepSec: rewindStepSec,
      nowEpochMs: nowMs, playbackRate: playbackRate
    )
    if switchedChapter { await mixer.playEarcon(.topicSwitch) }
    state = timeline.nextPlayingState(current: state)
    await publishNowPlayingMetadata()
  }

  public func addBookmarkAtCurrentPosition(nowEpochMs: Int64) async throws {
    guard let postId = timeline.activePostId else { return }
    let bookmark = PlaybackBookmark(
      bookmarkId: UUID().uuidString, postId: postId, unitId: timeline.activeUnitId,
      chapterId: timeline.activeChapter?.chapterId ?? "ch_01",
      offsetMs: timeline.currentChapterElapsedMs, createdAtEpochMs: nowEpochMs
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

  public func debugAdvanceChapterElapsedForTesting(elapsedMs: Int) {
    timeline.currentChapterElapsedMs = max(0, elapsedMs)
    state = timeline.nextPlayingState(current: state)
  }
}
