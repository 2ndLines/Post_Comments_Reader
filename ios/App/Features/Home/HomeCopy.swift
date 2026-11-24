import Foundation

/// Every user-visible string of the home feed in one place, so a test can scan it for banned wording.
enum HomeCopy {
  static var recommendedTab: String { String(appLocalized: "推荐") }
  static var favoritesTab: String { String(appLocalized: "收藏") }
  static var sampleBadge: String { String(appLocalized: "样帖") }
  static var loading: String { String(appLocalized: "正在加载") }
  static var loadingFeed: String { String(appLocalized: "正在加载推荐") }
  static var retry: String { String(appLocalized: "重试") }
  static var emptyRecommended: String { String(appLocalized: "暂时没有推荐") }
  static var emptyFavorites: String { String(appLocalized: "还没有收藏的帖子") }
  static var emptyFavoritesHint: String { String(appLocalized: "在帖子的更多菜单里选择收藏，就会出现在这里") }
  static var moreLabel: String { String(appLocalized: "更多") }
  static var addLabel: String { String(appLocalized: "添加帖子链接") }
  static var alreadyQueued: String { String(appLocalized: "已在播放列表") }
  static var moreActionsLabel: String { String(appLocalized: "更多操作") }
  static var expand: String { String(appLocalized: "展开") }
  static var expandBody: String { String(appLocalized: "展开全文") }
  static var collapseBody: String { String(appLocalized: "收起") }
  static var collapse: String { String(appLocalized: "收起") }
  static var deleteTitle: String { String(appLocalized: "删除这条收藏？") }
  static var deleteConfirm: String { String(appLocalized: "删除") }
  static var deleteCancel: String { String(appLocalized: "取消") }
  static var loadFailed: String { String(appLocalized: "推荐加载失败") }

  static var favoriteAction: String { String(appLocalized: "收藏") }
  static var unfavoriteAction: String { String(appLocalized: "取消收藏") }
  static var imageAttachmentBadge: String { String(appLocalized: "含配图") }

  static func title(for action: PostMenuAction, isFavorite: Bool = false) -> String {
    switch action {
    case .addToPlaylist: return String(appLocalized: "加入播放列表")
    case .playNext: return String(appLocalized: "接下来播放")
    case .toggleFavorite: return isFavorite ? unfavoriteAction : favoriteAction
    case .viewOriginal: return String(appLocalized: "查看原文")
    case .playNow: return String(appLocalized: "立即播放")
    case .delete: return String(appLocalized: "删除")
    }
  }

  static var allStrings: [String] {
    [
      recommendedTab, favoritesTab, sampleBadge, loading, loadingFeed, retry, emptyRecommended,
      emptyFavorites,
      emptyFavoritesHint, moreLabel, addLabel, alreadyQueued, moreActionsLabel, expandBody,
      collapseBody, expand, collapse, deleteTitle, deleteConfirm,
      deleteCancel,
      loadFailed, favoriteAction, unfavoriteAction, imageAttachmentBadge,
    ] + PostMenuAction.allCases.map { title(for: $0) }
  }
}
