import Foundation

/// The language the app's own text is shown in: the system's, or one of the shipped localizations.
///
/// The choice is stored in the app's `AppleLanguages` default, which iOS reads at launch, so a
/// change takes effect the next time the app opens.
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

  var id: String { rawValue }

  /// Each language is named in itself, so it can be found whatever language is showing.
  var title: String {
    switch self {
    case .system: return String(localized: "跟随系统")
    case .simplifiedChinese: return "简体中文"
    case .traditionalChinese: return "繁體中文"
    case .english: return "English"
    case .japanese: return "日本語"
    case .korean: return "한국어"
    case .german: return "Deutsch"
    case .french: return "Français"
    case .spanish: return "Español"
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
