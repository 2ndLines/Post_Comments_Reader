import Foundation
import SharedKit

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
