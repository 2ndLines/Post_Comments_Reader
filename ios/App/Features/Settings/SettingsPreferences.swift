import SwiftUI

enum AppearanceMode: CaseIterable, Equatable {
  case system, light, dark

  var title: String {
    switch self {
    case .system: return "跟随系统"
    case .light: return "浅色"
    case .dark: return "深色"
    }
  }

  var colorScheme: ColorScheme? {
    switch self {
    case .system: return nil
    case .light: return .light
    case .dark: return .dark
    }
  }
}

struct LanguageOption: Identifiable, Equatable {
  let code: String
  let title: String
  var id: String { code }

  /// Development list; the real list comes from the supported-language configuration.
  static let all = [
    LanguageOption(code: "zh-CN", title: "简体中文"),
    LanguageOption(code: "en", title: "English"),
    LanguageOption(code: "ja", title: "日本語"),
    LanguageOption(code: "ko", title: "한국어"),
    LanguageOption(code: "es", title: "Español"),
  ]
}

/// Local, non-secret app preferences shown in settings.
struct SettingsPreferences: Equatable {
  var appearance: AppearanceMode = .system
  var targetLanguageCode = "zh-CN"
  var passthroughLanguageCodes: Set<String> = ["zh-CN"]
  var defaultRate = 1.0
  var isAutoPlayNextEnabled = true
  var notifyFetchReady = true
  var notifySiteLoginExpired = true
  var notifySubscriptionReminder = true
  var notifyAnnouncements = false
  var isPrefetchWifiOnly = true
  var isLockScreenPrivacyEnabled = false

  var targetLanguageTitle: String {
    LanguageOption.all.first { $0.code == targetLanguageCode }?.title ?? targetLanguageCode
  }
}
