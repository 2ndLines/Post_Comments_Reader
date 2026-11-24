import Foundation

enum SettingsCopy {
  static let signInMethodApple = String(localized: "通过 Apple 登录")
  static let signInMethodEmail = String(localized: "邮箱验证码")
  static let title = String(localized: "设置")
  static let groupListening = String(localized: "收听")
  static let groupGeneral = String(localized: "通用")
  static let groupPrivacy = String(localized: "隐私与数据")
  static let groupSupport = String(localized: "支持")
  static let appLanguage = String(localized: "App 语言")
  static let appLanguageRestart = String(localized: "更改语言后，请重新打开 App 使其生效。")
  static let signOut = String(localized: "退出登录")
  static let deleteAccount = String(localized: "注销账号")
  static let deleteTitle = String(localized: "注销账号并删除所有数据？")
  static let deleteMessage = String(localized: "此操作无法撤销，本机和账号上的数据都会被清除。")
  static let deleteConfirm = String(localized: "确认注销")
  static let cancel = String(localized: "取消")
  static let signOutTitle = String(localized: "退出登录？")
  static let signOutMessage = String(localized: "退出后需要重新登录才能继续收听。")
  static let clearCacheTitle = String(localized: "清除音频缓存？")
  static let clearCacheMessage = String(localized: "已缓存的音频会被删除，再次收听时需要重新下载。")
  static let clearLocalTitle = String(localized: "清除本机数据？")
  static let clearLocalMessage = String(localized: "本机的缓存和收听记录会被清除，账号和云端数据不受影响。")
  static let clear = String(localized: "清除")
  static let signInMethod = String(localized: "登录方式")
  static let subscriptionPlan = String(localized: "订阅方案")
  static let targetLanguage = String(localized: "播报语言")
  static let passthroughLanguage = String(localized: "免译语言")
  static let groupPlayback = String(localized: "播放")
  static let defaultRate = String(localized: "默认播放倍速")
  static let autoPlayNext = String(localized: "连续播放")
  static let systemPermission = String(localized: "系统通知权限")
  static let permissionAllowed = String(localized: "已允许")
  static let groupReminders = String(localized: "提醒")
  static let remindersFooter = String(localized: "开启锁屏隐私后，通知不显示帖子标题。")
  static let notifyFetchReady = String(localized: "帖子准备完成")
  static let notifySiteLoginExpired = String(localized: "站点登录失效")
  static let notifySubscription = String(localized: "订阅到期与续费")
  static let notifyAnnouncements = String(localized: "产品公告")
  static let groupTheme = String(localized: "主题")
  static let audioCache = String(localized: "音频缓存")
  static let totalUsage = String(localized: "本机总占用")
  static let wifiOnlyPrefetch = String(localized: "仅 Wi-Fi 下预取")
  static let clearAudioCache = String(localized: "清除音频缓存")
  static let clearLocalData = String(localized: "清除本机数据")
  static let groupSiteLogins = String(localized: "站点登录")
  static let siteLoginsFooter = String(localized: "登录信息只保存在本机钥匙串，不会上传。")
  static let clearAllSiteLogins = String(localized: "清除全部站点登录信息")
  static let groupLockScreen = String(localized: "锁屏")
  static let lockScreenPrivacy = String(localized: "锁屏隐私模式")
  static let lockScreenPrivacyOn = String(localized: "锁屏隐私已开")
  static let site = String(localized: "站点")
  static let loginStatus = String(localized: "登录状态")
  static let siteSignedIn = String(localized: "已登录")
  static let siteSignOut = String(localized: "退出登录")
  static let groupFAQ = String(localized: "常见问题")
  static let feedback = String(localized: "意见反馈")
  static let version = String(localized: "版本")
  static let notAvailableYet = String(localized: "这一项即将提供")
  static let failed = String(localized: "操作失败，请稍后重试")
  static let siteLoginsEmpty = String(localized: "还没有登录过任何站点")

  static var allStrings: [String] {
    SettingsSection.allCases.map(\.title) + [
      title, groupListening, groupGeneral, groupPrivacy, groupSupport, appLanguage,
      appLanguageRestart, signOut, deleteAccount, deleteTitle, deleteMessage, deleteConfirm, cancel,
      signOutTitle, signOutMessage, clearCacheTitle, clearCacheMessage, clearLocalTitle,
      clearLocalMessage, clear,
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
