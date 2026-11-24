import Foundation
import SharedKit

/// Actor-isolated in-app notification store receiving live capture, login-expiry, and quota events.
actor AppNoticeStore: AppNoticeProviding {
  private let epochMsProvider: @Sendable () -> Int64
  private var items: [AppNotice] = []
  private var continuations: [UUID: AsyncStream<[AppNotice]>.Continuation] = [:]

  init(epochMsProvider: @escaping @Sendable () -> Int64, initialNotices: [AppNotice] = []) {
    self.epochMsProvider = epochMsProvider
    self.items = initialNotices
  }

  func notices() async -> [AppNotice] { items }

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
    emit()
  }

  func record(kind: AppNoticeKind, relatedDomain: String?) async {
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
    emit()
  }

  private func register(_ id: UUID, _ continuation: AsyncStream<[AppNotice]>.Continuation) {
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
