import Combine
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

  func refresh() async { notices = await provider.notices() }

  func markRead(_ notice: AppNotice) async {
    await provider.markRead(noticeId: notice.id)
    await refresh()
  }
}

actor StubNoticeProvider: AppNoticeProviding {
  private var items: [AppNotice]
  init(items: [AppNotice] = []) { self.items = items }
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
