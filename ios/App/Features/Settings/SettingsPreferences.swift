import SwiftUI

/// Local, non-secret app preferences shown in settings.
struct SettingsPreferences: Equatable {
  var appearance: AppearanceMode = .light
  var appLanguage = AppLanguage.stored {
    didSet { appLanguage.store() }
  }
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
  var isShareDiagnosticsEnabled = true

  var targetLanguageTitle: String {
    LanguageOption.all.first { $0.code == targetLanguageCode }?.title ?? targetLanguageCode
  }
}
