import Foundation
import SharedKit

/// Actor-isolated encrypted-disk-backed in-app notification store.
actor AppNoticeStore: AppNoticeProviding {
  private let epochMsProvider: @Sendable () -> Int64
  private let localStateStore: EncryptedLocalUserStateStore?
  private var notificationDispatcher: (any LocalNotificationDispatching)?
  private var items: [AppNotice] = []
  private var hasLoadedPersistedState = false
  private var continuations: [UUID: AsyncStream<[AppNotice]>.Continuation] = [:]

  init(
    epochMsProvider: @escaping @Sendable () -> Int64,
    initialNotices: [AppNotice] = [],
    localStateStore: EncryptedLocalUserStateStore? = nil,
    notificationDispatcher: (any LocalNotificationDispatching)? = nil
  ) {
    self.epochMsProvider = epochMsProvider
    self.items = initialNotices
    self.localStateStore = localStateStore
    self.notificationDispatcher = notificationDispatcher
  }

  func setNotificationDispatcher(_ dispatcher: (any LocalNotificationDispatching)?) {
    notificationDispatcher = dispatcher
  }

  func notices() async -> [AppNotice] {
    await loadPersistedStateIfNeeded()
    return items
  }

  nonisolated func noticeUpdates() -> AsyncStream<[AppNotice]> {
    let (stream, continuation) = AsyncStream<[AppNotice]>.makeStream()
    let id = UUID()
    Task { await self.register(id, continuation) }
    continuation.onTermination = { [weak self] _ in
      Task { await self?.remove(id) }
    }
    return stream
  }

  func markRead(noticeId: String) async {
    await loadPersistedStateIfNeeded()
    items = items.map { item in
      guard item.id == noticeId, !item.isRead else { return item }
      return AppNotice(
        id: item.id,
        kind: item.kind,
        relatedDomain: item.relatedDomain,
        createdAtEpochMs: item.createdAtEpochMs,
        isRead: true
      )
    }
    await localStateStore?.saveNotices(items)
    emit()
  }

  func record(kind: AppNoticeKind, relatedDomain: String?) async {
    await loadPersistedStateIfNeeded()
    let notice = AppNotice(
      id: UUID().uuidString,
      kind: kind,
      relatedDomain: relatedDomain,
      createdAtEpochMs: epochMsProvider(),
      isRead: false
    )
    items.insert(notice, at: 0)
    if items.count > 50 {
      items = Array(items.prefix(50))
    }
    await localStateStore?.saveNotices(items)
    emit()
    await notificationDispatcher?.dispatch(notice: notice)
  }

  func reloadForActiveAccount() async {
    items = []
    hasLoadedPersistedState = false
    await loadPersistedStateIfNeeded()
    emit()
  }

  func resetInMemoryState() {
    items = []
    hasLoadedPersistedState = false
    emit()
  }

  private func loadPersistedStateIfNeeded() async {
    guard !hasLoadedPersistedState else { return }
    hasLoadedPersistedState = true
    guard let persisted = await localStateStore?.loadNotices(), !persisted.isEmpty else { return }
    items = persisted
  }

  private func register(_ id: UUID, _ continuation: AsyncStream<[AppNotice]>.Continuation) async {
    await loadPersistedStateIfNeeded()
    continuations[id] = continuation
    continuation.yield(items)
  }

  private func remove(_ id: UUID) {
    continuations.removeValue(forKey: id)
  }

  private func emit() {
    for continuation in continuations.values {
      continuation.yield(items)
    }
  }
}
