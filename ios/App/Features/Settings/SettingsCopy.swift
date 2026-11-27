import Foundation

enum SettingsCopy {
  static var signInMethodApple: String { String(appLocalized: "通过 Apple 登录") }
  static var signInMethodEmail: String { String(appLocalized: "邮箱登录") }
  static var accountName: String { String(appLocalized: "用户名") }
  static var accountIdentifier: String { String(appLocalized: "账号邮箱") }
  static var permissionNotDetermined: String { String(appLocalized: "未设置") }
  static var permissionDenied: String { String(appLocalized: "未允许") }
  static var title: String { String(appLocalized: "设置") }
  static var groupListening: String { String(appLocalized: "收听") }
  static var groupGeneral: String { String(appLocalized: "通用") }
  static var groupPrivacy: String { String(appLocalized: "隐私与数据") }
  static var groupSupport: String { String(appLocalized: "支持") }
  static var appLanguage: String { String(appLocalized: "App 语言") }
  static var signOut: String { String(appLocalized: "退出登录") }
  static var deleteAccount: String { String(appLocalized: "注销账号") }
  static var deleteTitle: String { String(appLocalized: "注销账号并删除所有数据？") }
  static var deleteMessage: String { String(appLocalized: "此操作无法撤销，本机和账号上的数据都会被清除。") }
  static var deleteConfirm: String { String(appLocalized: "确认注销") }
  static var cancel: String { String(appLocalized: "取消") }
  static var signOutTitle: String { String(appLocalized: "退出登录？") }
  static var signOutMessage: String { String(appLocalized: "退出后需要重新登录才能继续收听。") }
  static var clearCacheTitle: String { String(appLocalized: "清除音频缓存？") }
  static var clearCacheMessage: String { String(appLocalized: "已缓存的音频会被删除，再次收听时需要重新下载。") }
  static var clearLocalTitle: String { String(appLocalized: "清除本机数据？") }
  static var clearLocalMessage: String { String(appLocalized: "本机的缓存和收听记录会被清除，账号和云端数据不受影响。") }
  static var clear: String { String(appLocalized: "清除") }
  static var signInMethod: String { String(appLocalized: "登录方式") }
  static var subscriptionPlan: String { String(appLocalized: "订阅方案") }
  static var targetLanguage: String { String(appLocalized: "播报语言") }
  static var passthroughLanguage: String { String(appLocalized: "免译语言") }
  static var groupPlayback: String { String(appLocalized: "播放") }
  static var defaultRate: String { String(appLocalized: "默认播放倍速") }
  static var autoPlayNext: String { String(appLocalized: "连续播放") }
  static var systemPermission: String { String(appLocalized: "系统通知权限") }
  static var permissionAllowed: String { String(appLocalized: "已允许") }
  static var groupReminders: String { String(appLocalized: "提醒") }
  static var remindersFooter: String { String(appLocalized: "开启锁屏隐私后，通知不显示帖子标题。") }
  static var notifyFetchReady: String { String(appLocalized: "帖子准备完成") }
  static var notifySiteLoginExpired: String { String(appLocalized: "站点登录失效") }
  static var notifySubscription: String { String(appLocalized: "订阅到期与续费") }
  static var notifyAnnouncements: String { String(appLocalized: "产品公告") }
  static var groupTheme: String { String(appLocalized: "主题") }
  static var audioCache: String { String(appLocalized: "音频缓存") }
  static var totalUsage: String { String(appLocalized: "本机总占用") }
  static var wifiOnlyPrefetch: String { String(appLocalized: "仅 Wi-Fi 下预取") }
  static var clearAudioCache: String { String(appLocalized: "清除音频缓存") }
  static var clearLocalData: String { String(appLocalized: "清除本机数据") }
  static var groupSiteLogins: String { String(appLocalized: "站点登录") }
  static var siteLoginsFooter: String { String(appLocalized: "登录信息只保存在本机钥匙串，不会上传。") }
  static var clearAllSiteLogins: String { String(appLocalized: "清除全部站点登录信息") }
  static var groupLockScreen: String { String(appLocalized: "锁屏") }
  static var lockScreenPrivacy: String { String(appLocalized: "锁屏隐私模式") }
  static var lockScreenPrivacyOn: String { String(appLocalized: "锁屏隐私已开") }
  static var site: String { String(appLocalized: "站点") }
  static var loginStatus: String { String(appLocalized: "登录状态") }
  static var siteSignedIn: String { String(appLocalized: "已登录") }
  static var siteSignOut: String { String(appLocalized: "退出登录") }
  static var groupFAQ: String { String(appLocalized: "常见问题") }
  static var feedback: String { String(appLocalized: "意见反馈") }
  static var diagnostics: String { String(appLocalized: "连接与故障诊断") }
  static var groupSelfCheck: String { String(appLocalized: "连通性与状态自检") }
  static var deviceNetwork: String { String(appLocalized: "本机网络") }
  static var backendService: String { String(appLocalized: "后端服务") }
  static var localStorage: String { String(appLocalized: "本机存储") }
  static var crashTelemetry: String { String(appLocalized: "崩溃遥测") }
  static var runSelfCheck: String { String(appLocalized: "重新检测") }
  static var checkingNow: String { String(appLocalized: "正在检测…") }
  static var groupRecentFaults: String { String(appLocalized: "近期脱敏异常记录") }
  static var noRecentFaults: String { String(appLocalized: "近期无异常记录") }
  static var copyDiagnosticsSummary: String { String(appLocalized: "复制脱敏诊断摘要") }
  static var clearDiagnostics: String { String(appLocalized: "清空诊断记录") }
  static var copiedDiagnosticsHint: String {
    String(appLocalized: "已复制脱敏诊断摘要（不含原帖、外链或凭证）")
  }
  static var diagnosticsPrivacyFooter: String {
    String(appLocalized: "诊断记录仅保存在本机，不包含原帖正文、外链、邮箱或登录凭证。")
  }
  static var version: String { String(appLocalized: "版本") }
  static var supportCode: String { String(appLocalized: "支持识别码") }
  static var notAvailableYet: String { String(appLocalized: "这一项即将提供") }
  static var failed: String { String(appLocalized: "操作失败，请稍后重试") }
  static var siteLoginsEmpty: String { String(appLocalized: "还没有登录过任何站点") }

  static var localLanguagePacks: String { String(appLocalized: "本地朗读语言包") }
  static var languagePackInstalled: String { String(appLocalized: "已安装") }
  static var languagePackDownload: String { String(appLocalized: "下载") }
  static var languagePackUnsupported: String { String(appLocalized: "暂不支持") }
  static var languagePacksEmpty: String { String(appLocalized: "没有需要翻译的语言") }
  static var languagePacksFooter: String {
    String(appLocalized: "本地朗读时，外语帖子会在本机翻译成播报语言。下载语言包后，没有网络也能翻译。")
  }
  static var languagePacksNeedNewerSystem: String {
    String(appLocalized: "本地翻译需要 iOS 26 或更高版本。")
  }
  static var languagePackStrings: [String] {
    [
      localLanguagePacks, languagePackInstalled, languagePackDownload, languagePackUnsupported,
      languagePacksEmpty, languagePacksFooter, languagePacksNeedNewerSystem,
    ]
  }

  static var allStrings: [String] {
    SettingsSection.allCases.map(\.title) + [
      title, groupListening, groupGeneral, groupPrivacy, groupSupport, appLanguage,
      signOut, deleteAccount, deleteTitle, deleteMessage, deleteConfirm, cancel,
      signOutTitle, signOutMessage, clearCacheTitle, clearCacheMessage, clearLocalTitle,
      clearLocalMessage, clear,
      signInMethod, subscriptionPlan, targetLanguage, passthroughLanguage, groupPlayback,
      defaultRate, autoPlayNext, systemPermission, permissionAllowed, groupReminders,
      remindersFooter, notifyFetchReady, notifySiteLoginExpired, notifySubscription,
      notifyAnnouncements, groupTheme, audioCache, totalUsage, wifiOnlyPrefetch, clearAudioCache,
      clearLocalData, groupSiteLogins, siteLoginsFooter, clearAllSiteLogins, groupLockScreen,
      lockScreenPrivacy, lockScreenPrivacyOn, site, loginStatus, siteSignedIn, siteSignOut,
      groupFAQ, feedback, version, notAvailableYet, failed, siteLoginsEmpty,
    ] + AppearanceMode.allCases.map(\.title) + languagePackStrings
  }
}
