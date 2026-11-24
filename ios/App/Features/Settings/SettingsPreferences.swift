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
    ("zh-CN", "简体中文"), ("zh-TW", "繁体中文"), ("en-US", "英语 美国"), ("en-GB", "英语 英国"),
    ("ja-JP", "日语"), ("ko-KR", "韩语"), ("es-ES", "西班牙语"), ("fr-FR", "法语"),
    ("de-DE", "德语"), ("pt-BR", "葡萄牙语"), ("it-IT", "意大利语"), ("ru-RU", "俄语"),
    ("id-ID", "印尼语"), ("th-TH", "泰语"), ("vi-VN", "越南语"), ("ar-SA", "阿拉伯语"),
  ].map { LanguageOption(code: $0.0, title: $0.1) }
}

/// Local, non-secret app preferences shown in settings.
struct SettingsPreferences: Equatable {
  var appearance: AppearanceMode = .light
  var targetLanguageCode = "zh-CN"
  var passthroughLanguageCodes: Set<String> = ["zh-CN", "zh-TW"]
  var defaultRate = 1.0
  var isAutoPlayNextEnabled = false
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
