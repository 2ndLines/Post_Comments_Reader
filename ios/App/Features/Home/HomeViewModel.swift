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
  /// The card whose 更多 sheet is open.
  @Published private(set) var actionTarget: PostCardModel?
  @Published private(set) var queuedPostIds: Set<String> = []
  @Published var hasUnreadNotices = false
  /// Set while the quota gate is showing for a post the user tried to start.
  @Published private(set) var pendingGate: (card: PostCardModel, options: QuotaGateOptions)?
  /// Display only: expanding a card never changes the text handed to playback.
  @Published private(set) var expandedPostIds: Set<String> = []

  var onViewOriginal: (PostCardModel) -> Void = { _ in }

  private let library: any PostLibraryProviding
  private let queue: any PlaybackQueueManaging
  private let playback: any PostPlaybackStarting
  private let quota: any QuotaReserving
  private let gate: any QuotaGateServicing

  init(
    library: any PostLibraryProviding, queue: any PlaybackQueueManaging,
    playback: any PostPlaybackStarting, quota: any QuotaReserving,
    gate: any QuotaGateServicing = PlaceholderQuotaServices()
  ) {
    self.library = library
    self.queue = queue
    self.playback = playback
    self.quota = quota
    self.gate = gate
  }

  func title(forPostId postId: String?) -> String {
    posts.first { $0.postId == postId }?.title ?? ""
  }

  func excerpt(forPostId postId: String?) -> String {
    posts.first { $0.postId == postId }?.excerpt ?? ""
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

  func openActions(for card: PostCardModel) async {
    queuedPostIds = Set(await queue.queue().map(\.postId))
    actionTarget = card
  }

  func closeActions() { actionTarget = nil }

  /// Tapping the card itself starts playback.
  func playNow(_ card: PostCardModel) async { await play(card) }

  func perform(_ action: PostMenuAction, on card: PostCardModel) async {
    actionTarget = nil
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
    let status = await gate.status(forPostId: card.postId)
    switch QuotaGateDecider.decide(isSample: card.isSample, source: .queueCard, status: status) {
    case .gate(let options):
      pendingGate = (card, options)
    case .proceed:
      if !card.isSample { await quota.reserveQuota(forPostId: card.postId) }
      await playback.startPlayback(postId: card.postId)
    }
  }

  func resolveGate(_ choice: QuotaGateChoice) async {
    guard let pending = pendingGate else { return }
    pendingGate = nil
    switch choice {
    case .cancel:
      return
    case .localReading:
      await gate.startLocalReading(postId: pending.card.postId)
    case .upgrade:
      guard let target = pending.options.upgradeTarget else { return }
      if await gate.upgrade(to: target) {
        await quota.reserveQuota(forPostId: pending.card.postId)
        await playback.startPlayback(postId: pending.card.postId)
      } else {
        pendingGate = pending
      }
    }
  }
}
