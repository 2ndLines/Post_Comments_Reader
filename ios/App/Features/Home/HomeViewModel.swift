import Foundation
import SharedKit

@MainActor
final class HomeViewModel: ObservableObject {
  enum LoadPhase: Equatable {
    case loading
    case loaded
    case failed
  }

  @Published private(set) var tab: HomeFeedTab = .recommended
  @Published private(set) var posts: [PostCardModel] = []
  @Published private(set) var phase: LoadPhase = .loading
  @Published private(set) var pendingDelete: PostCardModel?
  /// Display only: expanding a card never changes the text handed to playback.
  @Published private(set) var expandedPostIds: Set<String> = []

  var onViewOriginal: (PostCardModel) -> Void = { _ in }

  private let library: any PostLibraryProviding
  private let queue: any PlaybackQueueManaging
  private let playback: any PostPlaybackStarting
  private let quota: any QuotaReserving

  init(
    library: any PostLibraryProviding, queue: any PlaybackQueueManaging,
    playback: any PostPlaybackStarting, quota: any QuotaReserving
  ) {
    self.library = library
    self.queue = queue
    self.playback = playback
    self.quota = quota
  }

  func title(forPostId postId: String?) -> String {
    posts.first { $0.postId == postId }?.title ?? ""
  }

  var isEmpty: Bool { phase == .loaded && posts.isEmpty }

  func menuActions(for card: PostCardModel) -> [PostMenuAction] {
    PostMenuAction.actions(in: tab)
  }

  func load() async {
    phase = .loading
    posts = await library.posts(in: tab)
    phase = .loaded
  }

  func select(_ next: HomeFeedTab) async {
    guard next != tab else { return }
    tab = next
    await load()
  }

  func toggleExpanded(_ card: PostCardModel) {
    if expandedPostIds.contains(card.postId) {
      expandedPostIds.remove(card.postId)
    } else {
      expandedPostIds.insert(card.postId)
    }
  }

  func perform(_ action: PostMenuAction, on card: PostCardModel) async {
    switch action {
    case .playNow: await play(card)
    case .playNext: await queue.insertNext(postId: card.postId)
    case .addToPlaylist: await queue.appendToQueue(postId: card.postId)
    case .viewOriginal: onViewOriginal(card)
    case .delete: pendingDelete = card
    }
  }

  func cancelDelete() { pendingDelete = nil }

  func confirmDelete() async {
    guard let card = pendingDelete else { return }
    pendingDelete = nil
    do {
      try await library.deleteFavorite(postId: card.postId)
      posts.removeAll { $0.postId == card.postId }
    } catch {
      phase = .failed
    }
  }

  private func play(_ card: PostCardModel) async {
    if !card.isSample { await quota.reserveQuota(forPostId: card.postId) }
    await playback.startPlayback(postId: card.postId)
  }
}
