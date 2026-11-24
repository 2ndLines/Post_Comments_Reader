import SharedKit

enum SearchCopy {
  static let searchTitle = "搜索"
  static let searchPlaceholder = "在已有帖子中搜索"
  static let searchEmpty = "没有找到相关帖子"
  static let searchIdle = "输入关键词开始搜索"
  static let searchLabel = "搜索"
  static let noticesTitle = "通知"
  static let noticesEmpty = "暂无通知"
  static let noticesLabel = "通知"
  static let markRead = "标为已读"

  static func text(for kind: AppNoticeKind, domain: String?) -> String {
    switch kind {
    case .siteLoginExpired: return "\(domain ?? "站点")的登录已过期，请重新登录"
    case .postReady: return "帖子已准备好，可以收听"
    case .quotaLow: return "本期可用时长不多了"
    case .quotaExhausted: return "本期可用时长已用完"
    }
  }

  static var allStrings: [String] {
    [
      searchTitle, searchPlaceholder, searchEmpty, searchIdle, searchLabel, noticesTitle,
      noticesEmpty, noticesLabel, markRead,
    ]
      + [AppNoticeKind.siteLoginExpired, .postReady, .quotaLow, .quotaExhausted].map {
        text(for: $0, domain: nil)
      }
  }
}
