import Foundation
import SharedKit

/// Persistent playback queue backed by encrypted local disk storage and `PostLibraryProviding`.
actor PersistentPlaybackQueue: PlaybackQueueManaging {
  private let library: any PostLibraryProviding
  private let localStateStore: EncryptedLocalUserStateStore?
  private let epochMsProvider: @Sendable () -> Int64
  private var orderedPostIds: [String]
  private var cachedCards: [String: PostCardModel] = [:]
  private var removedPostIds: Set<String> = []
  private var hasLoadedPersistedState = false
  private var continuations: [UUID: AsyncStream<[PostCardModel]>.Continuation] = [:]

  init(
    library: any PostLibraryProviding,
    initialPostIds: [String] = [],
    localStateStore: EncryptedLocalUserStateStore? = nil,
    epochMsProvider: @escaping @Sendable () -> Int64 = AppServiceContainer.systemEpochMs
  ) {
    self.library = library
    self.localStateStore = localStateStore
    self.epochMsProvider = epochMsProvider
    self.orderedPostIds = initialPostIds
  }

  func queue() async -> [PostCardModel] {
    await loadPersistedStateIfNeeded()
    return await resolvedItems()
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
    await loadPersistedStateIfNeeded()
    removedPostIds.remove(postId)
    guard !orderedPostIds.contains(postId) else { return }
    if let card = await library.card(forPostId: postId) {
      cachedCards[postId] = card
    }
    orderedPostIds.append(postId)
    await persistState()
    await emit()
  }

  func syncAccountPosts(_ cards: [PostCardModel]) async {
    await loadPersistedStateIfNeeded()
    var didChange = false
    for card in cards {
      cachedCards[card.postId] = card
      if !removedPostIds.contains(card.postId), !orderedPostIds.contains(card.postId) {
        orderedPostIds.append(card.postId)
        didChange = true
      }
    }
    if didChange || !cards.isEmpty {
      await persistState()
      await emit()
    }
  }

  func insertNext(postId: String) async {
    await preparePostForInsertion(postId)
    orderedPostIds.removeAll { $0 == postId }
    orderedPostIds.insert(postId, at: 0)
    await persistState()
    await emit()
  }

  func insertAsCurrentAndShift(postId: String, currentPostId: String? = nil) async {
    await preparePostForInsertion(postId)
    let activeId = await resolveCurrentPostId(currentPostId)
    if let activeId, activeId == postId, orderedPostIds.contains(postId) {
      await persistState()
      await emit()
      return
    }
    orderedPostIds.removeAll { $0 == postId }
    if let activeId, let currentIndex = orderedPostIds.firstIndex(of: activeId) {
      orderedPostIds.insert(postId, at: currentIndex)
    } else {
      orderedPostIds.insert(postId, at: 0)
    }
    await persistState()
    await emit()
  }

  func insertAfterCurrent(postId: String, currentPostId: String? = nil) async {
    await preparePostForInsertion(postId)
    let activeId = await resolveCurrentPostId(currentPostId)
    if let activeId, activeId == postId, orderedPostIds.contains(postId) {
      await persistState()
      await emit()
      return
    }
    orderedPostIds.removeAll { $0 == postId }
    if let activeId, let currentIndex = orderedPostIds.firstIndex(of: activeId) {
      orderedPostIds.insert(postId, at: currentIndex + 1)
    } else {
      orderedPostIds.insert(postId, at: 0)
    }
    await persistState()
    await emit()
  }

  private func preparePostForInsertion(_ postId: String) async {
    await loadPersistedStateIfNeeded()
    removedPostIds.remove(postId)
    if let card = await library.card(forPostId: postId) {
      cachedCards[postId] = card
    }
  }

  private func resolveCurrentPostId(_ explicit: String?) async -> String? {
    if let explicit, !explicit.isEmpty { return explicit }
    return await localStateStore?.loadCurrentPlayback()?.postId
  }

  func removeFromQueue(postId: String) async {
    await loadPersistedStateIfNeeded()
    orderedPostIds.removeAll { $0 == postId }
    removedPostIds.insert(postId)
    await persistState()
    await emit()
  }

  func moveInQueue(postId: String, toIndex: Int) async {
    await loadPersistedStateIfNeeded()
    guard let from = orderedPostIds.firstIndex(of: postId) else { return }
    let removed = orderedPostIds.remove(at: from)
    let clamped = min(max(0, toIndex), orderedPostIds.count)
    orderedPostIds.insert(removed, at: clamped)
    await persistState()
    await emit()
  }

  func reloadForActiveAccount() async {
    orderedPostIds = []
    cachedCards = [:]
    removedPostIds = []
    hasLoadedPersistedState = false
    await loadPersistedStateIfNeeded()
    await emit()
  }

  func resetInMemoryState() async {
    orderedPostIds = []
    cachedCards = [:]
    removedPostIds = []
    hasLoadedPersistedState = false
    await emit()
  }

  private func loadPersistedStateIfNeeded() async {
    guard !hasLoadedPersistedState else { return }
    hasLoadedPersistedState = true
    guard let snapshot = await localStateStore?.loadQueueSnapshot() else { return }
    if !snapshot.orderedPostIds.isEmpty { orderedPostIds = snapshot.orderedPostIds }
    for card in snapshot.cachedCards { cachedCards[card.postId] = card }
    removedPostIds = Set(snapshot.removedPostIds)
  }

  private func persistState() async {
    guard let localStateStore else { return }
    let cards = orderedPostIds.compactMap { cachedCards[$0] }
    let snapshot = PersistedQueueSnapshot(
      orderedPostIds: orderedPostIds,
      cachedCards: cards,
      removedPostIds: Array(removedPostIds).sorted(),
      updatedAtEpochMs: epochMsProvider()
    )
    await localStateStore.saveQueueSnapshot(snapshot)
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
    await loadPersistedStateIfNeeded()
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
