import ConvergedAPI
import Foundation
import SharedKit

extension BffPostLibrary {
  func loadPersistedStateIfNeeded() async {
    guard !hasLoadedPersistedState else { return }
    hasLoadedPersistedState = true
    guard let snapshot = await localStateStore?.loadLibrarySnapshot() else { return }
    if !snapshot.recommendedCards.isEmpty { recommendedCards = snapshot.recommendedCards }
    if !snapshot.accountCards.isEmpty {
      accountCardsById = Dictionary(
        uniqueKeysWithValues: snapshot.accountCards.map { ($0.postId, $0) })
      accountOrder = snapshot.accountCards.map(\.postId)
    }
    if !snapshot.capturedCards.isEmpty {
      capturedCardsById = Dictionary(
        uniqueKeysWithValues: snapshot.capturedCards.map { ($0.postId, $0) })
      capturedOrder = snapshot.capturedCards.map(\.postId)
    }
    if !snapshot.favoritePostIds.isEmpty { favoritePostIds = snapshot.favoritePostIds }
  }

  func persistState() async {
    guard let localStateStore else { return }
    let snapshot = PersistedLibrarySnapshot(
      recommendedCards: recommendedCards,
      accountCards: accountOrder.compactMap { accountCardsById[$0] },
      capturedCards: capturedOrder.compactMap { capturedCardsById[$0] },
      favoritePostIds: favoritePostIds,
      updatedAtEpochMs: epochMsProvider()
    )
    await localStateStore.saveLibrarySnapshot(snapshot)
  }

  func reloadForActiveAccount() async {
    resetInMemoryCollections()
    await loadPersistedStateIfNeeded()
    notifyUpdated()
  }

  func resetInMemoryState() {
    resetInMemoryCollections()
    notifyUpdated()
  }

  private func resetInMemoryCollections() {
    recommendedCards = []
    accountCardsById = [:]
    accountOrder = []
    capturedCardsById = [:]
    capturedOrder = []
    favoritePostIds = []
    hasFetchedRemoteFeed = false
    hasLoadedPersistedState = false
  }

  func loadOrFetchCanonicalPost(postId: String) async throws -> CanonicalPost? {
    if let local = try? await postStore.loadPost(postId: postId) {
      return local
    }
    if let remote = try await fetchRemoteCanonicalPost(postId: postId, source: .feed) {
      try await postStore.savePost(remote, nowEpochMs: epochMsProvider())
      return remote
    }
    if let accountPost = try await fetchRemoteCanonicalPost(postId: postId, source: .account) {
      try await postStore.savePost(accountPost, nowEpochMs: epochMsProvider())
      return accountPost
    }
    if let fallback = Self.offlineFallbackSamplePost(for: postId) {
      try await postStore.savePost(fallback, nowEpochMs: epochMsProvider())
      return fallback
    }
    return nil
  }

  func refreshAccountPosts() async -> [PostCardModel] {
    await loadPersistedStateIfNeeded()
    let token = await sessionStore.currentAccessToken()
    let region = await sessionStore.currentRegion()
    guard !token.isEmpty else {
      accountCardsById = [:]
      accountOrder = []
      return []
    }
    let url = config.makeRouter(for: region).baseURL().appendingPathComponent(
      ConvergedApiRoute.accountPosts.relativePath)
    let headers = [
      "Authorization": "Bearer \(token)",
      "Accept": "application/json",
      "X-Region-Code": region.rawValue,
    ]
    guard
      let (status, data) = try? await transport.fetchData(
        url: url, method: "GET", headers: headers, body: nil),
      status == 200,
      let response = try? decoder.decode(BffAccountPostsResponseWire.self, from: data)
    else {
      return accountOrder.compactMap { accountCardsById[$0] }
    }
    let cards = response.items.map { item -> PostCardModel in
      if item.title == item.postId,
        let rec = recommendedCards.first(where: { $0.postId == item.postId })
      {
        return withFavoriteFlag(rec)
      }
      return item.toPostCardModel(isFavoriteOverride: favoritePostIds.contains(item.postId))
    }
    accountCardsById = Dictionary(uniqueKeysWithValues: cards.map { ($0.postId, $0) })
    accountOrder = cards.map(\.postId)
    await persistState()
    notifyUpdated()
    return cards
  }

  func refreshRecommendedIfNeeded() async {
    await loadPersistedStateIfNeeded()
    guard !hasFetchedRemoteFeed else { return }
    hasFetchedRemoteFeed = true
    guard
      let client = await makeConvergedAPIClient(
        config: config, transport: transport, sessionStore: sessionStore)
    else {
      if recommendedCards.isEmpty { recommendedCards = StubPostLibrary.defaultRecommended }
      return
    }
    if case .ok(let success) = try? await client.feedRecommended(),
      let items = try? success.body.json.items, !items.isEmpty
    {
      recommendedCards = items.map { item in
        item.toPostCardModel(isFavoriteOverride: favoritePostIds.contains(item.postId))
      }
      await persistState()
      notifyUpdated()
      return
    }
    if recommendedCards.isEmpty {
      recommendedCards = StubPostLibrary.defaultRecommended
    }
  }

  enum CanonicalPostSource { case feed, account }

  /// `nil` when signed out or the server has no such post; throws on transport, decoding or digest
  /// failures, as before the migration to the generated client.
  private func fetchRemoteCanonicalPost(postId: String, source: CanonicalPostSource)
    async throws -> CanonicalPost?
  {
    guard
      let client = await makeConvergedAPIClient(
        config: config, transport: transport, sessionStore: sessionStore)
    else { return nil }
    let post: Components.Schemas.ClientCanonicalPost
    switch source {
    case .feed:
      guard case .ok(let success) = try await client.feedPostCanonical(path: .init(postId: postId))
      else { return nil }
      post = try success.body.json
    case .account:
      guard
        case .ok(let success) = try await client.accountPostCanonical(path: .init(postId: postId))
      else { return nil }
      post = try success.body.json
    }
    return try post.toVerifiedCanonicalPost()
  }

  private static func offlineFallbackSamplePost(for postId: String) -> CanonicalPost? {
    guard let card = StubPostLibrary.catalog.first(where: { $0.postId == postId }) else {
      return nil
    }
    let bodyText = card.excerpt ?? card.title
    let units = [
      CanonicalUnit(
        unitId: "u_body", unitKind: .postBody, authorId: "author_op",
        isAnonymous: false, parentId: nil, rawText: "\(card.title)\n\(bodyText)"),
      CanonicalUnit(
        unitId: "u_c1", unitKind: .comment, authorId: "listener_1",
        isAnonymous: false, parentId: "u_body", rawText: bodyText),
    ]
    return CanonicalPost(
      postId: card.postId,
      sourceUrl: card.sourceUrl?.absoluteString ?? "https://\(card.sourceDomain)/",
      sourceDomain: card.sourceDomain,
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: card.mediaKind == .video, videoChapterMode: .none, detectedAudioLang: nil),
      units: units
    )
  }
}
