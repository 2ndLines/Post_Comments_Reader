import Foundation
import SharedKit

/// Local system-speech paths: network-loss / circuit-breaker queue fallback and mid-post quota
/// handover. While a reading is in progress the session is in `.offline(isReading: true)`; when it
/// returns the session holds as paused, and resuming starts the post again.
extension PlaybackEngine {
  public func startOfflineReading(postId: String) async throws {
    let generation = await beginSession(postId: postId, intent: .playing)
    if let post = try? await resolveLocalOrRemotePost(postId: postId) {
      try? await postStore.savePost(post, nowEpochMs: await clock.nowEpochMs())
      guard generation == activeGeneration else { return }
      timeline.resetForPost(post)
    }
    try await runOfflineFallback(
      startingPostId: postId, reason: .midPostQuotaExhaustedHandover, generation: generation)
  }

  func runOfflineFallback(
    startingPostId: String, reason: OfflineFallbackReason, generation: UInt64
  ) async throws {
    guard generation == activeGeneration else { return }
    clearRenderQueue()
    await mixer.stopRendering()
    session.mode = .offline(reason: reason, isReading: true)
    await publishNowPlayingMetadata()
    let outcome: OfflineFallbackOutcome
    do {
      outcome = try await offlineCoordinator.executeOfflineQueueFallback(
        startingPostId: startingPostId,
        candidatePostIds: candidateOfflinePostIds,
        languagePrefs: languagePrefs,
        playbackRate: playbackRate,
        reason: reason,
        onReadingPost: { [weak self] postId in
          await self?.offlineReadingMovedTo(postId: postId, generation: generation)
        }
      )
    } catch is CancellationError {
      return
    }
    guard generation == activeGeneration else { return }
    timeline.skippedPostIds = outcome.skippedPostIds
    if let activeId = outcome.activePostId {
      session.postId = activeId
      timeline.activePostId = activeId
      finishLocalReading(reason: reason)
    } else {
      session = PlaybackSessionModel()
    }
    await publishNowPlayingMetadata()
  }

  func offlineReadingMovedTo(postId: String, generation: UInt64) async {
    guard generation == activeGeneration, session.postId != postId else { return }
    session.postId = postId
    if let post = try? await postStore.loadPost(postId: postId), generation == activeGeneration {
      timeline.resetForPost(post)
    }
    await publishNowPlayingMetadata()
  }

  func handleQuotaHandover(
    _ handover: QuotaExhaustedHandoverEvent, postId: String, generation: UInt64
  ) async throws {
    timeline.remainingQuotaMs = handover.remainingQuotaMs
    // Let the cloud audio that was already delivered finish before local speech takes over.
    session.phase = .finished
    await pumpRendering(generation: generation, coveringMs: Int.max)
    try await waitForCloudTrackToDrain(generation: generation)
    guard generation == activeGeneration else { return }
    clearRenderQueue()
    await mixer.stopRendering()
    let reason = OfflineFallbackReason.midPostQuotaExhaustedHandover
    session.mode = .offline(reason: reason, isReading: true)
    await publishNowPlayingMetadata()
    do {
      try await offlineCoordinator.executeQuotaExhaustedHandover(
        postId: postId, handoverUnits: handover.handoverUnits,
        targetLanguage: languagePrefs.targetLang, playbackRate: playbackRate)
    } catch is CancellationError {
      return
    }
    guard generation == activeGeneration else { return }
    finishLocalReading(reason: reason)
    await publishNowPlayingMetadata()
  }

  private func finishLocalReading(reason: OfflineFallbackReason) {
    session.mode = .offline(reason: reason, isReading: false)
    session.intent = .paused
    session.phase = .finished
  }

  /// Waits for the delivered cloud audio to finish, bounded by its remaining length (plus a grace
  /// period) so a stalled output cannot block the handover forever. Time spent paused is not
  /// counted: the listener's pause holds the handover too.
  private func waitForCloudTrackToDrain(generation: UInt64) async throws {
    let stepMs = 100
    let first = await refreshTransport()
    let remainingMs = max(0, first.scheduledEndMs - first.positionMs)
    var budgetMs = Int(Double(remainingMs) / max(0.5, playbackRate)) + 500
    while generation == activeGeneration {
      let snapshot = await refreshTransport()
      if snapshot.hasDrained || snapshot.scheduledEndMs == 0 || budgetMs <= 0 { return }
      try await clock.sleepMs(stepMs)
      if session.intent == .playing { budgetMs -= stepMs }
    }
  }
}
