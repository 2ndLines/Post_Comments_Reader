import Foundation

/// The pages reachable from the settings root. Site logins live inside 隐私与安全.
enum SettingsSection: CaseIterable, Identifiable {
  case account, subscription, playback, notifications, appLanguage, appearance
  case security, storage, help, about

  var id: Self { self }

  var title: String {
    switch self {
    case .account: return String(appLocalized: "账号")
    case .subscription: return String(appLocalized: "订阅管理")
    case .playback: return String(appLocalized: "播报设置")
    case .notifications: return String(appLocalized: "App 通知")
    case .appLanguage: return String(appLocalized: "App 语言")
    case .appearance: return String(appLocalized: "外观")
    case .security: return String(appLocalized: "隐私与安全")
    case .storage: return String(appLocalized: "存储空间")
    case .help: return String(appLocalized: "帮助中心")
    case .about: return String(appLocalized: "关于")
    }
  }
}
