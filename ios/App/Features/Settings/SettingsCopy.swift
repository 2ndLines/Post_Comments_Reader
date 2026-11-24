import Foundation

enum SettingsSection: CaseIterable, Identifiable {
  case account, playback, notifications, appearance, storage, privacy, siteLogins, subscription,
    help, about

  var id: Self { self }

  var title: String {
    switch self {
    case .account: return "账号"
    case .playback: return "播放"
    case .notifications: return "通知"
    case .appearance: return "外观"
    case .storage: return "存储"
    case .privacy: return "隐私与安全"
    case .siteLogins: return "站点登录"
    case .subscription: return "订阅"
    case .help: return "帮助"
    case .about: return "关于"
    }
  }
}

enum SettingsCopy {
  static let title = "设置"
  static let signOut = "退出登录"
  static let deleteAccount = "注销账号并删除数据"
  static let deleteTitle = "注销账号并删除所有数据？"
  static let deleteMessage = "此操作无法撤销，本机和账号上的数据都会被清除。"
  static let deleteConfirm = "确认注销"
  static let cancel = "取消"
  static let siteLoginsEmpty = "还没有登录过任何站点"
  static let siteLoginsHint = "在应用内浏览器里登录某个站点后，它会出现在这里"
  static let siteSignOut = "退出登录"
  static let siteSignedIn = "已登录"
  static let notAvailableYet = "这一项即将提供"
  static let failed = "操作失败，请稍后重试"

  static var allStrings: [String] {
    SettingsSection.allCases.map(\.title) + [
      title, signOut, deleteAccount, deleteTitle, deleteMessage, deleteConfirm, cancel,
      siteLoginsEmpty, siteLoginsHint, siteSignOut, siteSignedIn, notAvailableYet, failed,
    ]
  }
}
