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
  /// Set while playback auto-advance hit zero quota in background/lock-screen (IOS-QUEUE-03).
  @Published private(set) var deferredBackgroundGate:
    (card: PostCardModel, options: QuotaGateOptions)?
  /// Lock-screen notice shown when auto-advance pauses due to exhausted quota.
  @Published private(set) var lockScreenQuotaNotice: String?
  /// Display only: expanding a card never changes the text handed to playback.
  @Published private(set) var expandedPostIds: Set<String> = []

  var onViewOriginal: (PostCardModel) -> Void = { _ in }
  /// Called once a tapped card has started playing, so the full player can open over the feed.
  var onOpenPlayer: () -> Void = {}
  /// Called to pause audio playback when background auto-advance hits exhausted quota.
  var onPausePlayback: () async -> Void = {}
  /// Called to update or clear lock-screen notice text on quota exhaustion.
  var onUpdateLockScreenNotice: (String?) async -> Void = { _ in }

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

  /// Every card shown so far, so the mini player keeps its title after the visible tab changes.
  private var seenCards: [String: PostCardModel] = [:]

  func title(forPostId postId: String?) -> String {
    card(forPostId: postId)?.title ?? ""
  }

  func excerpt(forPostId postId: String?) -> String {
    card(forPostId: postId)?.excerpt ?? ""
  }

  private func card(forPostId postId: String?) -> PostCardModel? {
    guard let postId else { return nil }
    return posts.first { $0.postId == postId } ?? seenCards[postId]
  }

  var isEmpty: Bool { phase == .loaded && posts.isEmpty }

  func menuActions(for card: PostCardModel) -> [PostMenuAction] {
    PostMenuAction.actions(
      in: tab, allowsOriginalLink: !PlatformName.isInternalSampleDomain(card.sourceDomain))
  }

  func load() async {
    phase = .loading
    posts = await library.posts(in: tab)
    for card in posts { seenCards[card.postId] = card }
    phase = .loaded
  }

  /// Pull-to-refresh: keeps the current list on screen (the system spinner shows progress)
  /// instead of swapping it for the full-page loading state.
  func refresh() async {
    posts = await library.posts(in: tab)
    for card in posts { seenCards[card.postId] = card }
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
  func playNow(_ card: PostCardModel) async {
    if await play(card) { onOpenPlayer() }
  }

  func perform(_ action: PostMenuAction, on card: PostCardModel) async {
    actionTarget = nil
    switch action {
    case .playNow:
      if await play(card) { onOpenPlayer() }
    case .playNext: await queue.insertNext(postId: card.postId)
    case .addToPlaylist: await queue.appendToQueue(postId: card.postId)
    case .toggleFavorite:
      try? await library.setFavorite(postId: card.postId, isFavorite: !card.isFavorite)
      await load()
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

  /// The playing post always belongs to the playlist, so next and previous have a neighbour.
  private func start(_ card: PostCardModel) async {
    seenCards[card.postId] = card
    if await !queue.queue().contains(where: { $0.postId == card.postId }) {
      await queue.insertNext(postId: card.postId)
    }
    await playback.startPlayback(postId: card.postId)
  }

  @discardableResult
  private func play(_ card: PostCardModel) async -> Bool {
    let status = await gate.status(forPostId: card.postId)
    switch QuotaGateDecider.decide(isSample: card.isSample, source: .queueCard, status: status) {
    case .gate(let options):
      pendingGate = (card, options)
      return false
    case .proceed:
      if !card.isSample { await quota.reserveQuota(forPostId: card.postId) }
      await start(card)
      return true
    }
  }

  /// Handles auto-advance when the next queued post encounters exhausted quota (IOS-QUEUE-03).
  /// Never auto-switches to local TTS when paused in background or lock screen.
  func handleAutoAdvanceQuotaExhausted(for card: PostCardModel, isAppInForeground: Bool) async {
    let status = await gate.status(forPostId: card.postId)
    guard
      case .gate(let options) = QuotaGateDecider.decide(
        isSample: card.isSample, source: .nextPrevious, status: status)
    else {
      return
    }
    if isAppInForeground {
      deferredBackgroundGate = nil
      lockScreenQuotaNotice = nil
      pendingGate = (card, options)
      return
    }
    await onPausePlayback()
    let notice = QuotaCopy.backgroundExhaustedLockScreenTitle
    lockScreenQuotaNotice = notice
    await onUpdateLockScreenNotice(notice)
    deferredBackgroundGate = (card, options)
    pendingGate = nil
  }

  /// Presents any quota gate deferred while the app was in background or lock screen.
  func handleDidReturnToForeground() async {
    guard let deferred = deferredBackgroundGate else { return }
    deferredBackgroundGate = nil
    lockScreenQuotaNotice = nil
    await onUpdateLockScreenNotice(nil)
    pendingGate = deferred
  }

  func resolveGate(_ choice: QuotaGateChoice) async {
    guard let pending = pendingGate else { return }
    pendingGate = nil
    switch choice {
    case .cancel:
      return
    case .localReading:
      await gate.startLocalReading(postId: pending.card.postId)
      onOpenPlayer()
    case .upgrade:
      guard let target = pending.options.upgradeTarget else { return }
      if await gate.upgrade(to: target) {
        deferredBackgroundGate = nil
        lockScreenQuotaNotice = nil
        await quota.reserveQuota(forPostId: pending.card.postId)
        await start(pending.card)
        onOpenPlayer()
      } else {
        pendingGate = pending
      }
    }
  }
}
