import SharedKit

enum SearchCopy {
  static let searchTitle = "搜索"
  static let searchPlaceholder = "搜索帖子标题或平台"
  static let searchEmpty = "没有找到相关帖子"
  static let searchIdle = "搜索播放列表、收藏和推荐"
  static let searchLabel = "搜索"
  static let ownSection = "播放列表与收藏"
  static let recommendedSection = "推荐"
  static let noticesTitle = "通知"
  static let noticesEmpty = "没有新通知"
  static let noticesLabel = "通知"
  static let newSection = "新通知"
  static let earlierSection = "更早"
  static let actionListen = "去收听"
  static let actionRelogin = "重新登录"
  static let actionSubscription = "查看订阅"

  static func text(for kind: AppNoticeKind, domain: String?) -> String {
    switch kind {
    case .siteLoginExpired: return "\(domain ?? "站点")的登录已失效，需要重新登录"
    case .postReady: return "帖子已准备好，可以收听"
    case .quotaLow: return "本期可用时长不多了"
    case .quotaExhausted: return "本期可用时长已用完"
    }
  }

  static func action(for kind: AppNoticeKind) -> String {
    switch kind {
    case .postReady: return actionListen
    case .siteLoginExpired: return actionRelogin
    case .quotaLow, .quotaExhausted: return actionSubscription
    }
  }

  /// Relative time such as 刚刚 / 5 分钟前 / 2 小时前 / 3 天前.
  static func timeLabel(createdAtEpochMs: Int64, nowEpochMs: Int64) -> String {
    let seconds = max(0, (nowEpochMs - createdAtEpochMs) / 1_000)
    switch seconds {
    case ..<60: return "刚刚"
    case ..<3_600: return "\(seconds / 60) 分钟前"
    case ..<86_400: return "\(seconds / 3_600) 小时前"
    default: return "\(seconds / 86_400) 天前"
    }
  }

  static var allStrings: [String] {
    [
      searchTitle, searchPlaceholder, searchEmpty, searchIdle, searchLabel, ownSection,
      recommendedSection, noticesTitle, noticesEmpty, noticesLabel, newSection, earlierSection,
      actionListen, actionRelogin, actionSubscription,
    ]
      + [AppNoticeKind.siteLoginExpired, .postReady, .quotaLow, .quotaExhausted].map {
        text(for: $0, domain: nil)
      }
  }
}
