import Foundation

/// The language the app's own text is shown in: the system's, or one of the shipped localizations.
///
/// The choice is saved and applied at once; it is also written to `AppleLanguages` so the
/// system agrees with it from the next launch.
enum AppLanguage: String, CaseIterable, Identifiable {
  case system
  case simplifiedChinese = "zh-Hans"
  case traditionalChinese = "zh-Hant"
  case english = "en"
  case japanese = "ja"
  case korean = "ko"
  case german = "de"
  case french = "fr"
  case spanish = "es"
  case brazilianPortuguese = "pt-BR"
  case italian = "it"
  case russian = "ru"
  case arabic = "ar"

  var id: String { rawValue }

  /// Each language is named in itself, so it can be found whatever language is showing.
  var title: String {
    switch self {
    case .system: return String(appLocalized: "跟随系统")
    case .simplifiedChinese: return "简体中文"
    case .traditionalChinese: return "繁體中文"
    case .english: return "English"
    case .japanese: return "日本語"
    case .korean: return "한국어"
    case .german: return "Deutsch"
    case .french: return "Français"
    case .spanish: return "Español"
    case .brazilianPortuguese: return "Português (Brasil)"
    case .italian: return "Italiano"
    case .russian: return "Русский"
    case .arabic: return "العربية"
    }
  }

  private static let storageKey = "pcr.appLanguage"

  /// The saved choice; `system` when none was made.
  static var stored: AppLanguage {
    UserDefaults.standard.string(forKey: storageKey).flatMap(AppLanguage.init(rawValue:)) ?? .system
  }

  func store() {
    let defaults = UserDefaults.standard
    if self == .system {
      defaults.removeObject(forKey: Self.storageKey)
      defaults.removeObject(forKey: "AppleLanguages")
    } else {
      defaults.set(rawValue, forKey: Self.storageKey)
      defaults.set([rawValue], forKey: "AppleLanguages")
    }
  }
}
