import Combine
import Foundation
import SharedKit

actor StubNoticeProvider: AppNoticeProviding {
  private var items: [AppNotice]
  init(items: [AppNotice] = StubNoticeProvider.sample) { self.items = items }

  /// Development notices so the bell and sheet show something before the real service exists.
  static var sample: [AppNotice] {
    let now = Int64(Date().timeIntervalSince1970 * 1_000)
    return [
      AppNotice(
        id: "n1", kind: .postReady, relatedDomain: nil, createdAtEpochMs: now - 300_000,
        isRead: false),
      AppNotice(
        id: "n2", kind: .siteLoginExpired, relatedDomain: "v2ex.com",
        createdAtEpochMs: now - 7_200_000, isRead: false),
      AppNotice(
        id: "n3", kind: .quotaLow, relatedDomain: nil, createdAtEpochMs: now - 172_800_000,
        isRead: true),
    ]
  }
  func notices() async -> [AppNotice] { items }
  nonisolated func noticeUpdates() -> AsyncStream<[AppNotice]> { AsyncStream { $0.finish() } }
  func markRead(noticeId: String) async {
    items = items.map {
      $0.id == noticeId
        ? AppNotice(
          id: $0.id, kind: $0.kind, relatedDomain: $0.relatedDomain,
          createdAtEpochMs: $0.createdAtEpochMs, isRead: true) : $0
    }
  }
}
