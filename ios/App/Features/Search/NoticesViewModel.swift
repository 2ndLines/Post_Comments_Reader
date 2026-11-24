import Combine
import Foundation
import SharedKit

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
