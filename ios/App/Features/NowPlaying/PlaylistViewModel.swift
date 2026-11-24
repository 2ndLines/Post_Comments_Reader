import Combine
import SharedKit

@MainActor
final class PlaylistViewModel: ObservableObject {
  @Published private(set) var items: [PostCardModel] = []
  private let queue: any PlaybackQueueManaging

  init(queue: any PlaybackQueueManaging) { self.queue = queue }

  var isEmpty: Bool { items.isEmpty }

  func refresh() async { items = await queue.queue() }

  func remove(_ card: PostCardModel) async {
    await queue.removeFromQueue(postId: card.postId)
    await refresh()
  }

  func move(_ card: PostCardModel, by offset: Int) async {
    guard let index = items.firstIndex(of: card) else { return }
    let target = min(max(0, index + offset), items.count - 1)
    guard target != index else { return }
    await queue.moveInQueue(postId: card.postId, toIndex: target)
    await refresh()
  }
}
