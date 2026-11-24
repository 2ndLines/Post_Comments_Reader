import Foundation

/// The pages reachable from the settings root. Site logins live inside 隐私与安全.
enum SettingsSection: CaseIterable, Identifiable {
  case account, subscription, playback, notifications, appearance, security, storage, help, about

  var id: Self { self }

  var title: String {
    switch self {
    case .account: return "账号"
    case .subscription: return "订阅管理"
    case .playback: return "播报设置"
    case .notifications: return "App 通知"
    case .appearance: return "外观"
    case .security: return "隐私与安全"
    case .storage: return "存储空间"
    case .help: return "帮助中心"
    case .about: return "关于"
    }
  }
}

/// Legal and support documents opened in the in-app browser. Placeholder addresses until legal supplies the real ones.
enum SettingsDocument: CaseIterable {
  case terms, privacy, legal, feedback

  var title: String {
    switch self {
    case .terms: return "服务条款"
    case .privacy: return "隐私政策"
    case .legal: return "法律声明"
    case .feedback: return "意见反馈"
    }
  }

  var url: URL? {
    switch self {
    case .terms: return URL(string: "https://www.example.com/legal/terms")
    case .privacy: return URL(string: "https://www.example.com/legal/privacy")
    case .legal: return URL(string: "https://www.example.com/legal/notices")
    case .feedback: return URL(string: "https://www.example.com/support/feedback")
    }
  }
}

enum SettingsCopy {
  static let signInMethodApple = "通过 Apple 登录"
  static let signInMethodEmail = "邮箱验证码"
  static let title = "设置"
  static let groupListening = "收听"
  static let groupGeneral = "通用"
  static let groupPrivacy = "隐私与数据"
  static let groupSupport = "支持"
  static let appLanguage = "App 语言"
  static let appLanguageValue = "简体中文"
  static let signOut = "退出登录"
  static let deleteAccount = "注销账号"
  static let deleteTitle = "注销账号并删除所有数据？"
  static let deleteMessage = "此操作无法撤销，本机和账号上的数据都会被清除。"
  static let deleteConfirm = "确认注销"
  static let cancel = "取消"
  static let signInMethod = "登录方式"
  static let subscriptionPlan = "订阅方案"
  static let targetLanguage = "播报语言"
  static let passthroughLanguage = "免译语言"
  static let groupPlayback = "播放"
  static let defaultRate = "默认播放倍速"
  static let autoPlayNext = "连续播放"
  static let systemPermission = "系统通知权限"
  static let permissionAllowed = "已允许"
  static let groupReminders = "提醒"
  static let remindersFooter = "开启锁屏隐私后，通知不显示帖子标题。"
  static let notifyFetchReady = "帖子准备完成"
  static let notifySiteLoginExpired = "站点登录失效"
  static let notifySubscription = "订阅到期与续费"
  static let notifyAnnouncements = "产品公告"
  static let groupTheme = "主题"
  static let audioCache = "音频缓存"
  static let totalUsage = "本机总占用"
  static let wifiOnlyPrefetch = "仅 Wi-Fi 下预取"
  static let clearAudioCache = "清除音频缓存"
  static let clearLocalData = "清除本机数据"
  static let groupSiteLogins = "站点登录"
  static let siteLoginsFooter = "登录信息只保存在本机钥匙串，不会上传。"
  static let clearAllSiteLogins = "清除全部站点登录信息"
  static let groupLockScreen = "锁屏"
  static let lockScreenPrivacy = "锁屏隐私模式"
  static let lockScreenPrivacyOn = "锁屏隐私已开"
  static let site = "站点"
  static let loginStatus = "登录状态"
  static let siteSignedIn = "已登录"
  static let siteSignOut = "退出登录"
  static let groupFAQ = "常见问题"
  static let feedback = "意见反馈"
  static let version = "版本"
  static let notAvailableYet = "这一项即将提供"
  static let failed = "操作失败，请稍后重试"
  static let siteLoginsEmpty = "还没有登录过任何站点"

  static var allStrings: [String] {
    SettingsSection.allCases.map(\.title) + [
      title, groupListening, groupGeneral, groupPrivacy, groupSupport, appLanguage,
      appLanguageValue, signOut, deleteAccount, deleteTitle, deleteMessage, deleteConfirm, cancel,
      signInMethod, subscriptionPlan, targetLanguage, passthroughLanguage, groupPlayback,
      defaultRate, autoPlayNext, systemPermission, permissionAllowed, groupReminders,
      remindersFooter, notifyFetchReady, notifySiteLoginExpired, notifySubscription,
      notifyAnnouncements, groupTheme, audioCache, totalUsage, wifiOnlyPrefetch, clearAudioCache,
      clearLocalData, groupSiteLogins, siteLoginsFooter, clearAllSiteLogins, groupLockScreen,
      lockScreenPrivacy, lockScreenPrivacyOn, site, loginStatus, siteSignedIn, siteSignOut,
      groupFAQ, feedback, version, notAvailableYet, failed, siteLoginsEmpty,
    ] + AppearanceMode.allCases.map(\.title)
  }
}
