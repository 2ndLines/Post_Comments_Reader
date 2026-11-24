import Combine
import Foundation
import SharedKit

@MainActor
final class SearchViewModel: ObservableObject {
  enum Phase: Equatable {
    case idle
    case results([PostCardModel])
    case empty
  }

  @Published var query = ""
  @Published private(set) var phase: Phase = .idle
  private let library: any PostLibraryProviding

  init(library: any PostLibraryProviding) { self.library = library }

  func runSearch() async {
    let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else {
      phase = .idle
      return
    }
    let found = await library.search(query: trimmed)
    phase = found.isEmpty ? .empty : .results(found)
  }
}

@MainActor
final class NoticesViewModel: ObservableObject {
  @Published private(set) var notices: [AppNotice] = []
  private let provider: any AppNoticeProviding

  init(provider: any AppNoticeProviding) { self.provider = provider }

  var isEmpty: Bool { notices.isEmpty }
  var hasUnread: Bool { notices.contains { !$0.isRead } }
  var unread: [AppNotice] { notices.filter { !$0.isRead } }
  var earlier: [AppNotice] { notices.filter(\.isRead) }

  func refresh() async { notices = await provider.notices() }

  /// Closing the sheet marks everything read; items stay unread while it is open.
  func markAllRead() async {
    for notice in notices where !notice.isRead { await provider.markRead(noticeId: notice.id) }
    await refresh()
  }

  func markRead(_ notice: AppNotice) async {
    await provider.markRead(noticeId: notice.id)
    await refresh()
  }
}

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
