import Foundation
import SharedKit

/// Dynamic playback queue backed by any `PostLibraryProviding` source so newly captured
/// and fetched posts can be queued, reordered, and streamed to listeners in real time.
actor PersistentPlaybackQueue: PlaybackQueueManaging {
  private let library: any PostLibraryProviding
  private var orderedPostIds: [String]
  private var cachedCards: [String: PostCardModel] = [:]
  private var continuations: [UUID: AsyncStream<[PostCardModel]>.Continuation] = [:]

  init(library: any PostLibraryProviding, initialPostIds: [String] = []) {
    self.library = library
    self.orderedPostIds = initialPostIds
  }

  func queue() async -> [PostCardModel] {
    await resolvedItems()
  }

  nonisolated func queueUpdates() -> AsyncStream<[PostCardModel]> {
    let (stream, continuation) = AsyncStream<[PostCardModel]>.makeStream()
    let id = UUID()
    Task { await self.register(id, continuation) }
    continuation.onTermination = { [weak self] _ in
      Task { await self?.remove(id) }
    }
    return stream
  }

  func appendToQueue(postId: String) async {
    guard !orderedPostIds.contains(postId) else { return }
    if let card = await library.card(forPostId: postId) {
      cachedCards[postId] = card
    }
    orderedPostIds.append(postId)
    await emit()
  }

  func syncAccountPosts(_ cards: [PostCardModel]) async {
    var didChange = false
    for card in cards {
      cachedCards[card.postId] = card
      if !orderedPostIds.contains(card.postId) {
        orderedPostIds.append(card.postId)
        didChange = true
      }
    }
    if didChange || !cards.isEmpty {
      await emit()
    }
  }

  func insertNext(postId: String) async {
    if let card = await library.card(forPostId: postId) {
      cachedCards[postId] = card
    }
    orderedPostIds.removeAll { $0 == postId }
    orderedPostIds.insert(postId, at: 0)
    await emit()
  }

  func removeFromQueue(postId: String) async {
    orderedPostIds.removeAll { $0 == postId }
    await emit()
  }

  func moveInQueue(postId: String, toIndex: Int) async {
    guard let from = orderedPostIds.firstIndex(of: postId) else { return }
    let removed = orderedPostIds.remove(at: from)
    let clamped = min(max(0, toIndex), orderedPostIds.count)
    orderedPostIds.insert(removed, at: clamped)
    await emit()
  }

  private func resolvedItems() async -> [PostCardModel] {
    var result: [PostCardModel] = []
    result.reserveCapacity(orderedPostIds.count)
    for id in orderedPostIds {
      if let live = await library.card(forPostId: id) {
        cachedCards[id] = live
        result.append(live)
      } else if let cached = cachedCards[id] {
        result.append(cached)
      }
    }
    return result
  }

  private func register(_ id: UUID, _ continuation: AsyncStream<[PostCardModel]>.Continuation) async
  {
    continuations[id] = continuation
    continuation.yield(await resolvedItems())
  }

  private func remove(_ id: UUID) {
    continuations.removeValue(forKey: id)
  }

  private func emit() async {
    let snapshot = await resolvedItems()
    for continuation in continuations.values {
      continuation.yield(snapshot)
    }
  }
}
