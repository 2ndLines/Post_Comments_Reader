import Foundation
import SharedKit

/// Development playback core: a tiny state machine so the screens are usable before the engine is wired.
actor StubPlaybackController: PlaybackControlling, PlaybackResuming {
  private var state: PlaybackSessionState = .idle

  func currentState() async -> PlaybackSessionState { state }

  func startPlayback(postId: String, preferences: DirectorPreferences) async throws {
    state = .playingCloudPrimary(postId: postId, chapterId: "c1", elapsedMs: 0)
  }

  func pausePlayback() async {
    if case .playingCloudPrimary(let postId, let chapterId, let elapsedMs) = state {
      state = .paused(postId: postId, chapterId: chapterId, elapsedMs: elapsedMs)
    }
  }

  func resumePlayback() async {
    if case .paused(let postId, let chapterId, let elapsedMs) = state {
      state = .playingCloudPrimary(postId: postId, chapterId: chapterId, elapsedMs: elapsedMs)
    }
  }

  func setPlaybackRate(_ rate: Double) async {}
  func handleRemoteNextChapter() async {}
  func handleRemotePreviousOrRewind(prevGuardSec: Double, rewindStepSec: Double) async {}
  func addBookmarkAtCurrentPosition(nowEpochMs: Int64) async throws {}
  func setLockScreenPrivacyEnabled(_ isEnabled: Bool) async {}
}

/// Starts playback through the playback core; carries only the post id and closed-enum preferences.
struct ControllerBackedPlayback: PostPlaybackStarting {
  let controller: any PlaybackControlling
  func startPlayback(postId: String) async {
    try? await controller.startPlayback(postId: postId, preferences: DirectorPreferences())
  }
}

/// In-memory queue over a fixed catalogue of cards.
actor InMemoryPlaybackQueue: PlaybackQueueManaging {
  private var items: [PostCardModel] = []
  private let catalog: [PostCardModel]

  init(catalog: [PostCardModel]) { self.catalog = catalog }

  func queue() async -> [PostCardModel] { items }
  nonisolated func queueUpdates() -> AsyncStream<[PostCardModel]> { AsyncStream { $0.finish() } }

  func appendToQueue(postId: String) async {
    if let card = catalog.first(where: { $0.postId == postId }), !items.contains(card) {
      items.append(card)
    }
  }

  func insertNext(postId: String) async {
    guard let card = catalog.first(where: { $0.postId == postId }) else { return }
    items.removeAll { $0 == card }
    items.insert(card, at: 0)
  }

  func removeFromQueue(postId: String) async { items.removeAll { $0.postId == postId } }

  func moveInQueue(postId: String, toIndex: Int) async {
    guard let from = items.firstIndex(where: { $0.postId == postId }) else { return }
    let card = items.remove(at: from)
    items.insert(card, at: min(max(0, toIndex), items.count))
  }
}
