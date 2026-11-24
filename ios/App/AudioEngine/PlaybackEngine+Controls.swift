import Foundation
import SharedKit

extension PlaybackEngine {
  public func seek(toMilliseconds positionMs: Int) async {
    timeline.applySeek(toMilliseconds: positionMs)
    state = timeline.nextPlayingState(current: state)
    await publishNowPlayingMetadata()
  }

  public func transcriptEntries(forPostId postId: String) async -> [PlaybackTranscriptEntry] {
    let cards = timeline.activePostId == postId ? await sseClient.transcriptCards() : []
    let timings = timeline.activePostId == postId ? timeline.utteranceTimings : []
    let post = try? await postStore.loadPost(postId: postId)
    return PlaybackEngineTranscriptMapper.buildEntries(cards: cards, timings: timings, post: post)
  }

  public func startOfflineReading(postId: String) async throws {
    state = .buffering(postId: postId)
    if let post = try await postStore.loadPost(postId: postId) {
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
    state = timeline.applyOfflineOutcome(outcome, reason: reason)
    await publishNowPlayingMetadata()
  }

  func publishNowPlayingMetadata() async {
    let source = timeline.buildNowPlayingSource(playbackRate: playbackRate)
    await privacyGuard.publish(source: source, isPrivacyEnabled: isLockScreenPrivacyEnabled)
  }
}
