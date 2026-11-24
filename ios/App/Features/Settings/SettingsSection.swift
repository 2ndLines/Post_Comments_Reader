import Foundation

/// The pages reachable from the settings root. Site logins live inside 隐私与安全.
enum SettingsSection: CaseIterable, Identifiable {
  case account, subscription, playback, notifications, appLanguage, appearance
  case security, storage, help, about

  var id: Self { self }

  var title: String {
    switch self {
    case .account: return String(localized: "账号")
    case .subscription: return String(localized: "订阅管理")
    case .playback: return String(localized: "播报设置")
    case .notifications: return String(localized: "App 通知")
    case .appLanguage: return String(localized: "App 语言")
    case .appearance: return String(localized: "外观")
    case .security: return String(localized: "隐私与安全")
    case .storage: return String(localized: "存储空间")
    case .help: return String(localized: "帮助中心")
    case .about: return String(localized: "关于")
    }
  }
}
