import Foundation
import SharedKit

enum PostMenuAction: CaseIterable, Equatable {
  case addToPlaylist, playNext, toggleFavorite, viewOriginal, playNow, delete

  /// Menu entries depend on the tab and whether the card has an external original URL.
  static func actions(in tab: HomeFeedTab, allowsOriginalLink: Bool = true) -> [PostMenuAction] {
    var list: [PostMenuAction]
    switch tab {
    case .recommended:
      list = [.addToPlaylist, .playNext, .toggleFavorite, .viewOriginal, .playNow]
    case .favorites:
      list = [.addToPlaylist, .playNext, .viewOriginal, .playNow, .delete]
    }
    if !allowsOriginalLink {
      list.removeAll { $0 == .viewOriginal }
    }
    return list
  }
}
