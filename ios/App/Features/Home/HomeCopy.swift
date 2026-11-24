import Foundation

/// Every user-visible string of the home feed in one place, so a test can scan it for banned wording.
enum HomeCopy {
  static let recommendedTab = "推荐"
  static let favoritesTab = "收藏"
  static let sampleBadge = "样帖试听"
  static let loading = "正在加载"
  static let loadingFeed = "正在加载推荐"
  static let retry = "重试"
  static let emptyRecommended = "暂时没有推荐"
  static let emptyFavorites = "还没有收藏的帖子"
  static let emptyFavoritesHint = "在帖子的更多菜单里选择收藏，就会出现在这里"
  static let moreLabel = "更多"
  static let addLabel = "添加帖子链接"
  static let alreadyQueued = "已在播放列表"
  static let moreActionsLabel = "更多操作"
  static let expand = "展开"
  static let expandBody = "展开全文"
  static let collapseBody = "收起"
  static let collapse = "收起"
  static let deleteTitle = "删除这条收藏？"
  static let deleteConfirm = "删除"
  static let deleteCancel = "取消"
  static let loadFailed = "推荐加载失败"

  static func title(for action: PostMenuAction) -> String {
    switch action {
    case .addToPlaylist: return "加入播放列表"
    case .playNext: return "接下来播放"
    case .viewOriginal: return "查看原文"
    case .playNow: return "立即播放"
    case .delete: return "删除"
    }
  }

  static var allStrings: [String] {
    [
      recommendedTab, favoritesTab, sampleBadge, loading, loadingFeed, retry, emptyRecommended,
      emptyFavorites,
      emptyFavoritesHint, moreLabel, addLabel, alreadyQueued, moreActionsLabel, expandBody,
      collapseBody, expand, collapse, deleteTitle, deleteConfirm,
      deleteCancel,
      loadFailed,
    ] + PostMenuAction.allCases.map(title(for:))
  }
}
