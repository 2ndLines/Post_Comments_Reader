import Foundation
import SharedKit

/// Production `PostLibraryProviding` combining BFF recommended feed, locally captured posts,
/// and encrypted `CanonicalPost` persistence with SHA-256 verification.
actor BffPostLibrary: PostLibraryProviding {
  let config: BffRuntimeConfig
  let transport: any StreamingHttpTransport
  let sessionStore: BffSessionStore
  let postStore: any EncryptedPostStoring
  let localStateStore: EncryptedLocalUserStateStore?
  let epochMsProvider: @Sendable () -> Int64
  let decoder = JSONDecoder()

  var recommendedCards: [PostCardModel] = []
  var accountCardsById: [String: PostCardModel] = [:]
  var accountOrder: [String] = []
  var capturedCardsById: [String: PostCardModel] = [:]
  var capturedOrder: [String] = []
  var favoritePostIds: [String] = []
  var hasFetchedRemoteFeed = false
  var hasLoadedPersistedState = false
  var continuations: [UUID: AsyncStream<Void>.Continuation] = [:]

  init(
    config: BffRuntimeConfig,
    transport: any StreamingHttpTransport,
    sessionStore: BffSessionStore,
    postStore: any EncryptedPostStoring,
    epochMsProvider: @escaping @Sendable () -> Int64,
    localStateStore: EncryptedLocalUserStateStore? = nil
  ) {
    self.config = config
    self.transport = transport
    self.sessionStore = sessionStore
    self.postStore = postStore
    self.localStateStore = localStateStore
    self.epochMsProvider = epochMsProvider
  }

  func posts(in tab: HomeFeedTab) async -> [PostCardModel] {
    await loadPersistedStateIfNeeded()
    switch tab {
    case .recommended:
      await refreshRecommendedIfNeeded()
      return orderedRecommendedCards()
    case .favorites:
      return favoritePostIds.compactMap { resolveCard(postId: $0) }
    }
  }

  func search(query: String) async -> [PostCardModel] {
    await loadPersistedStateIfNeeded()
    let needle = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    guard !needle.isEmpty else { return [] }
    return uniqueAllCards().filter {
      $0.title.lowercased().contains(needle)
        || $0.sourceDomain.lowercased().contains(needle)
        || PlatformName.display(for: $0.sourceDomain).lowercased().contains(needle)
    }
  }

  func card(forPostId postId: String) async -> PostCardModel? {
    await loadPersistedStateIfNeeded()
    return resolveCard(postId: postId)
  }

  nonisolated func libraryUpdates() -> AsyncStream<Void> {
    let (stream, continuation) = AsyncStream<Void>.makeStream()
    let id = UUID()
    Task { await self.registerContinuation(id, continuation) }
    continuation.onTermination = { [weak self] _ in
      Task { await self?.removeContinuation(id) }
    }
    return stream
  }

  func setFavorite(postId: String, isFavorite: Bool) async throws(StorageSecurityError) {
    await loadPersistedStateIfNeeded()
    favoritePostIds.removeAll { $0 == postId }
    if isFavorite {
      favoritePostIds.insert(postId, at: 0)
    }
    await persistState()
    notifyUpdated()
  }

  func isFavorite(postId: String) async -> Bool {
    await loadPersistedStateIfNeeded()
    return favoritePostIds.contains(postId)
  }

  func deleteFavorite(postId: String) async throws(StorageSecurityError) {
    await loadPersistedStateIfNeeded()
    favoritePostIds.removeAll { $0 == postId }
    await persistState()
    notifyUpdated()
  }

  func registerCapturedPost(_ post: CanonicalPost, title: String) async {
    await loadPersistedStateIfNeeded()
    let excerpt = post.units.first(where: { $0.unitKind == .postBody })?.cleanText
    let card = PostCardModel(
      postId: post.postId,
      title: title,
      sourceDomain: post.sourceDomain,
      sourceUrl: URL(string: post.sourceUrl),
      excerpt: excerpt.map { String($0.prefix(160)) },
      mediaKind: post.videoChapter.hasVideo ? .video : .none,
      isSample: false,
      isFavorite: favoritePostIds.contains(post.postId)
    )
    capturedCardsById[post.postId] = card
    capturedOrder.removeAll { $0 == post.postId }
    capturedOrder.insert(post.postId, at: 0)
    if !favoritePostIds.contains(post.postId) {
      favoritePostIds.insert(post.postId, at: 0)
    }
    await persistState()
    notifyUpdated()
  }

  func refreshRecommendedFeed() async {
    hasFetchedRemoteFeed = false
    await refreshRecommendedIfNeeded()
  }

  func orderedRecommendedCards() -> [PostCardModel] {
    let source = recommendedCards.isEmpty ? StubPostLibrary.defaultRecommended : recommendedCards
    let updated = source.map { withFavoriteFlag($0) }
    return updated.filter(\.isSample) + updated.filter { !$0.isSample }
  }

  func resolveCard(postId: String) -> PostCardModel? {
    if let captured = capturedCardsById[postId] { return withFavoriteFlag(captured) }
    if let accountCard = accountCardsById[postId] {
      if accountCard.title == postId,
        let rec = recommendedCards.first(where: { $0.postId == postId })
      {
        return withFavoriteFlag(rec)
      }
      return withFavoriteFlag(accountCard)
    }
    if let rec = recommendedCards.first(where: { $0.postId == postId }) {
      return withFavoriteFlag(rec)
    }
    if let fallback = StubPostLibrary.defaultRecommended.first(where: { $0.postId == postId }) {
      return withFavoriteFlag(fallback)
    }
    return nil
  }

  func notifyUpdated() {
    for continuation in continuations.values { continuation.yield(()) }
  }

  private func uniqueAllCards() -> [PostCardModel] {
    var seen = Set<String>()
    var result: [PostCardModel] = []
    for id in capturedOrder {
      if let card = capturedCardsById[id], seen.insert(card.postId).inserted {
        result.append(withFavoriteFlag(card))
      }
    }
    for id in accountOrder {
      if let card = accountCardsById[id], seen.insert(card.postId).inserted {
        result.append(withFavoriteFlag(card))
      }
    }
    for card in orderedRecommendedCards() where seen.insert(card.postId).inserted {
      result.append(card)
    }
    return result
  }

  func withFavoriteFlag(_ card: PostCardModel) -> PostCardModel {
    let isFav = favoritePostIds.contains(card.postId)
    guard isFav != card.isFavorite else { return card }
    return PostCardModel(
      postId: card.postId,
      title: card.title,
      sourceDomain: card.sourceDomain,
      sourceUrl: card.sourceUrl,
      excerpt: card.excerpt,
      mediaKind: card.mediaKind,
      thumbnailUrl: card.thumbnailUrl,
      mediaCount: card.mediaCount,
      estimatedDurationSec: card.estimatedDurationSec,
      requiresSiteLogin: card.requiresSiteLogin,
      isSample: card.isSample,
      isFavorite: isFav
    )
  }

  private func registerContinuation(_ id: UUID, _ continuation: AsyncStream<Void>.Continuation) {
    continuations[id] = continuation
  }

  private func removeContinuation(_ id: UUID) {
    continuations.removeValue(forKey: id)
  }
}
