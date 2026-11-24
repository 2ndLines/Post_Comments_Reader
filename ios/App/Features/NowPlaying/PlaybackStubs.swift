import Foundation
import SharedKit

/// Development playback core: a tiny state machine so the screens are usable before the engine is wired.
actor StubPlaybackController: PlaybackControlling, PlaybackResuming, PlaybackSeeking {
  private var postId: String?
  private var elapsedBeforeMs = 0
  private var resumedAt: Date?

  func currentState() async -> PlaybackSessionState {
    guard let postId else { return .idle }
    let elapsed = elapsedMs()
    if resumedAt == nil {
      return .paused(postId: postId, chapterId: "c1", elapsedMs: elapsed)
    }
    return .playingCloudPrimary(postId: postId, chapterId: "c1", elapsedMs: elapsed)
  }

  func startPlayback(postId: String, preferences: DirectorPreferences) async throws {
    self.postId = postId
    elapsedBeforeMs = 0
    resumedAt = Date()
  }

  func pausePlayback() async {
    guard resumedAt != nil else { return }
    elapsedBeforeMs = elapsedMs()
    resumedAt = nil
  }

  func resumePlayback() async {
    guard postId != nil, resumedAt == nil else { return }
    resumedAt = Date()
  }

  func seek(toMilliseconds position: Int) async {
    elapsedBeforeMs = max(0, position)
    if resumedAt != nil { resumedAt = Date() }
  }

  func setPlaybackRate(_ rate: Double) async {}
  func handleRemoteNextChapter() async { skip(by: 15_000) }
  func handleRemotePreviousOrRewind(prevGuardSec: Double, rewindStepSec: Double) async {
    skip(by: -15_000)
  }
  func addBookmarkAtCurrentPosition(nowEpochMs: Int64) async throws {}
  func setLockScreenPrivacyEnabled(_ isEnabled: Bool) async {}

  private func elapsedMs() -> Int {
    let running = resumedAt.map { Int(Date().timeIntervalSince($0) * 1_000) } ?? 0
    return elapsedBeforeMs + running
  }

  private func skip(by deltaMs: Int) {
    let target = max(0, elapsedMs() + deltaMs)
    elapsedBeforeMs = target
    if resumedAt != nil { resumedAt = Date() }
  }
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

  init(catalog: [PostCardModel], initialPostIds: [String] = []) {
    self.catalog = catalog
    items = initialPostIds.compactMap { id in catalog.first { $0.postId == id } }
  }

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
