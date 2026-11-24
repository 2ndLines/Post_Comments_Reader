import Foundation

/// Every user-visible string of the home feed in one place, so a test can scan it for banned wording.
enum HomeCopy {
  static let recommendedTab = String(localized: "推荐")
  static let favoritesTab = String(localized: "收藏")
  static let sampleBadge = String(localized: "样帖")
  static let loading = String(localized: "正在加载")
  static let loadingFeed = String(localized: "正在加载推荐")
  static let retry = String(localized: "重试")
  static let emptyRecommended = String(localized: "暂时没有推荐")
  static let emptyFavorites = String(localized: "还没有收藏的帖子")
  static let emptyFavoritesHint = String(localized: "在帖子的更多菜单里选择收藏，就会出现在这里")
  static let moreLabel = String(localized: "更多")
  static let addLabel = String(localized: "添加帖子链接")
  static let alreadyQueued = String(localized: "已在播放列表")
  static let moreActionsLabel = String(localized: "更多操作")
  static let expand = String(localized: "展开")
  static let expandBody = String(localized: "展开全文")
  static let collapseBody = String(localized: "收起")
  static let collapse = String(localized: "收起")
  static let deleteTitle = String(localized: "删除这条收藏？")
  static let deleteConfirm = String(localized: "删除")
  static let deleteCancel = String(localized: "取消")
  static let loadFailed = String(localized: "推荐加载失败")

  static func title(for action: PostMenuAction) -> String {
    switch action {
    case .addToPlaylist: return String(localized: "加入播放列表")
    case .playNext: return String(localized: "接下来播放")
    case .viewOriginal: return String(localized: "查看原文")
    case .playNow: return String(localized: "立即播放")
    case .delete: return String(localized: "删除")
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
