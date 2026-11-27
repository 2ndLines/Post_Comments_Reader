import Foundation
import SharedKit

struct SlidingWindowCoordinatorState: Sendable {
  var isAwaitingWindowContinuation = false
  var wasAbortedByPauseTimeout = false
  var isContinuationInFlight = false
  var remainingUtteranceCount = 0
  var lastWindowPaused: WindowPausedEvent?
  var continuationTask: Task<Void, Never>?

  var needsContinuation: Bool {
    isAwaitingWindowContinuation || wasAbortedByPauseTimeout
  }

  mutating func recordWindowPaused(_ event: WindowPausedEvent) {
    lastWindowPaused = event
    remainingUtteranceCount = max(0, event.remainingUtteranceCount)
    isAwaitingWindowContinuation = event.remainingUtteranceCount > 0
  }

  mutating func clearPendingContinuation() {
    isAwaitingWindowContinuation = false
    wasAbortedByPauseTimeout = false
    isContinuationInFlight = false
    remainingUtteranceCount = 0
  }

  mutating func resetAll() {
    continuationTask?.cancel()
    continuationTask = nil
    lastWindowPaused = nil
    clearPendingContinuation()
  }
}

/// Sliding-window low-water continuation ($W_{\text{low\_water\_sec}}$) and pause-timeout
/// active SSE stream disconnection ($T_{\text{pause\_abort\_sec}}$).
extension PlaybackEngine {
  var lowWaterThresholdMs: Int {
    Int((config.lowWaterBufferSec * 1000.0).rounded())
  }

  var pauseAbortTimeoutMs: Int {
    Int((config.pauseAbortTimeoutSec * 1000.0).rounded())
  }

  public func waitForSlidingWindowContinuation() async {
    let inFlight = slidingWindow.continuationTask
    await inFlight?.value
  }

  func resetSlidingWindowForNewSession() {
    cancelPauseAbortTimer()
    slidingWindow.resetAll()
  }

  func clearStreamTaskIfMatching(_ candidate: Task<Void, Error>) {
    if streamTask == candidate {
      streamTask = nil
    }
  }

  func handleWindowPaused(_ paused: WindowPausedEvent, generation: UInt64) async {
    guard generation == activeGeneration else { return }
    await sseClient.syncWindowPaused(paused)
    if paused.remainingUtteranceCount > 0 {
      slidingWindow.recordWindowPaused(paused)
    } else {
      slidingWindow.clearPendingContinuation()
    }
  }

  func bufferedPlaybackDurationMs(snapshot: RenderTransportSnapshot) -> Int {
    let onTrackRemainingMs = max(0, snapshot.scheduledEndMs - snapshot.positionMs)
    return onTrackRemainingMs + max(0, timeline.pendingDurationEstimateMs)
  }

  func shouldContinueImmediatelyAfterWindowClose(generation: UInt64) async -> Bool {
    guard generation == activeGeneration,
      session.mode == .cloud,
      session.phase == .streaming,
      session.intent == .playing,
      session.haltedUnitId == nil,
      slidingWindow.needsContinuation
    else { return false }
    let snapshot = await mixer.transportSnapshot()
    return bufferedPlaybackDurationMs(snapshot: snapshot) <= lowWaterThresholdMs
  }

  func evaluateLowWaterContinuation(snapshot: RenderTransportSnapshot, generation: UInt64) async {
    guard canLaunchBackgroundContinuation(snapshot: snapshot, generation: generation) else {
      return
    }
    guard let postId = session.postId else { return }
    slidingWindow.isContinuationInFlight = true
    slidingWindow.isAwaitingWindowContinuation = false
    slidingWindow.wasAbortedByPauseTimeout = false
    _ = await sseClient.advanceDemandRevision()
    let lastAckSeq = await sseClient.currentLastAckUtteranceSeq()
    let resumeUnitId = lastAckSeq == 0 ? trackFeed.anchorUnitId : nil
    let preferences = activeDirectorPreferences

    let task = Task { [weak self] in
      guard let self else { return }
      await self.executeBackgroundWindowContinuation(
        postId: postId,
        preferences: preferences,
        startUnitId: resumeUnitId,
        generation: generation
      )
    }
    slidingWindow.continuationTask = task
  }

  private func canLaunchBackgroundContinuation(
    snapshot: RenderTransportSnapshot, generation: UInt64
  ) -> Bool {
    guard generation == activeGeneration,
      session.mode == .cloud,
      session.phase == .streaming,
      session.intent == .playing,
      session.haltedUnitId == nil,
      slidingWindow.needsContinuation,
      !slidingWindow.isContinuationInFlight,
      streamTask == nil
    else { return false }
    return bufferedPlaybackDurationMs(snapshot: snapshot) <= lowWaterThresholdMs
  }

  private func executeBackgroundWindowContinuation(
    postId: String,
    preferences: DirectorPreferences,
    startUnitId: String?,
    generation: UInt64
  ) async {
    defer {
      if generation == activeGeneration {
        slidingWindow.isContinuationInFlight = false
      }
    }
    guard let post = try? await resolveLocalOrRemotePost(postId: postId),
      generation == activeGeneration
    else { return }
    try? await runCloudStream(
      post: post,
      preferences: preferences,
      startUnitId: startUnitId,
      continuesSession: true,
      generation: generation
    )
  }

  // MARK: - Pause-Timeout Active Stream Abort

  func startPauseAbortTimer(generation: UInt64) {
    cancelPauseAbortTimer()
    let timeoutMs = pauseAbortTimeoutMs
    let activeClock = clock
    pauseAbortTimerTask = Task { [weak self] in
      do {
        try await activeClock.sleepMs(timeoutMs)
        guard !Task.isCancelled else { return }
        await self?.handlePauseAbortTimeout(generation: generation)
      } catch {
        // Cancelled before pauseAbortTimeoutSec elapsed.
      }
    }
  }

  func cancelPauseAbortTimer() {
    pauseAbortTimerTask?.cancel()
    pauseAbortTimerTask = nil
  }

  private func handlePauseAbortTimeout(generation: UInt64) {
    pauseAbortTimerTask = nil
    guard generation == activeGeneration,
      session.intent == .paused,
      session.mode == .cloud,
      session.phase == .streaming,
      session.haltedUnitId == nil
    else { return }
    guard streamTask != nil || slidingWindow.isContinuationInFlight else { return }
    streamTask?.cancel()
    streamTask = nil
    slidingWindow.continuationTask?.cancel()
    slidingWindow.continuationTask = nil
    slidingWindow.isContinuationInFlight = false
    slidingWindow.wasAbortedByPauseTimeout = true
    pauseAbortedStreamCount += 1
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
