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
    if let remote = try await fetchRemoteCanonicalPost(
      relativePath: ConvergedApiRoute.feedPostCanonical.relativePath(
        substituting: ["postId": postId])
    ) {
      try await postStore.savePost(remote, nowEpochMs: epochMsProvider())
      return remote
    }
    if let accountPost = try await fetchRemoteCanonicalPost(
      relativePath: ConvergedApiRoute.accountPostCanonical.relativePath(
        substituting: ["postId": postId])
    ) {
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
    let token = await sessionStore.currentAccessToken()
    let region = await sessionStore.currentRegion()
    guard !token.isEmpty else {
      if recommendedCards.isEmpty { recommendedCards = StubPostLibrary.defaultRecommended }
      return
    }
    let url = config.makeRouter(for: region).baseURL().appendingPathComponent(
      ConvergedApiRoute.feedRecommended.relativePath)
    let headers = [
      "Authorization": "Bearer \(token)",
      "Accept": "application/json",
      "X-Region-Code": region.rawValue,
    ]
    if let (status, data) = try? await transport.fetchData(
      url: url, method: "GET", headers: headers, body: nil),
      status == 200,
      let response = try? decoder.decode(BffRecommendedFeedResponseWire.self, from: data),
      !response.items.isEmpty
    {
      recommendedCards = response.items.map { item in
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

  private func fetchRemoteCanonicalPost(relativePath: String) async throws -> CanonicalPost? {
    let token = await sessionStore.currentAccessToken()
    guard !token.isEmpty else { return nil }
    let region = await sessionStore.currentRegion()
    let url = config.makeRouter(for: region).baseURL().appendingPathComponent(relativePath)
    let headers = [
      "Authorization": "Bearer \(token)",
      "Accept": "application/json",
      "X-Region-Code": region.rawValue,
    ]
    let (status, data) = try await transport.fetchData(
      url: url, method: "GET", headers: headers, body: nil)
    guard status == 200 else { return nil }
    let wire = try decoder.decode(BffCanonicalPostWire.self, from: data)
    for unit in wire.units {
      let expected = DeterministicTextCleaner.computeUnitSha256(
        unitId: unit.unitId, authorId: unit.authorId, cleanText: unit.cleanText)
      if expected.lowercased() != unit.textSha256.lowercased() {
        throw AudioEngineError.integrityViolation(postId: wire.postId, unitId: unit.unitId)
      }
    }
    return wire.toCanonicalPost()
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
