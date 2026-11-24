import Foundation
import SharedKit

enum PostMenuAction: CaseIterable, Equatable {
  case addToPlaylist, playNext, viewOriginal, playNow, delete

  /// Menu entries depend on where the post is shown; only favourites can delete.
  static func actions(in tab: HomeFeedTab) -> [PostMenuAction] {
    switch tab {
    case .recommended: return [.addToPlaylist, .playNext, .viewOriginal, .playNow]
    case .favorites: return [.addToPlaylist, .playNext, .viewOriginal, .playNow, .delete]
    }
  }
}
