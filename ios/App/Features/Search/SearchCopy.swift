import SharedKit

enum SearchCopy {
  static var searchTitle: String { String(appLocalized: "搜索") }
  static var searchPlaceholder: String { String(appLocalized: "搜索帖子标题或平台") }
  static var searchEmpty: String { String(appLocalized: "没有找到相关帖子") }
  static var searchIdle: String { String(appLocalized: "搜索播放列表、收藏和推荐") }
  static var searchLabel: String { String(appLocalized: "搜索") }
  static var ownSection: String { String(appLocalized: "播放列表与收藏") }
  static var recommendedSection: String { String(appLocalized: "推荐") }
  static var noticesTitle: String { String(appLocalized: "通知") }
  static var noticesEmpty: String { String(appLocalized: "没有新通知") }
  static var noticesLabel: String { String(appLocalized: "通知") }
  static var newSection: String { String(appLocalized: "新通知") }
  static var earlierSection: String { String(appLocalized: "更早") }
  static var actionListen: String { String(appLocalized: "去收听") }
  static var actionRelogin: String { String(appLocalized: "重新登录") }
  static var actionSubscription: String { String(appLocalized: "查看订阅") }

  static func text(for kind: AppNoticeKind, domain: String?) -> String {
    switch kind {
    case .siteLoginExpired:
      return String(appLocalized: "\(domain ?? String(appLocalized: "站点"))的登录已失效，需要重新登录")
    case .postReady: return String(appLocalized: "帖子已准备好，可以收听")
    case .quotaLow: return String(appLocalized: "本期可用时长不多了")
    case .quotaExhausted: return String(appLocalized: "本期可用时长已用完")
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
    case ..<60: return String(appLocalized: "刚刚")
    case ..<3_600: return String(appLocalized: "\(seconds / 60) 分钟前")
    case ..<86_400: return String(appLocalized: "\(seconds / 3_600) 小时前")
    default: return String(appLocalized: "\(seconds / 86_400) 天前")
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
