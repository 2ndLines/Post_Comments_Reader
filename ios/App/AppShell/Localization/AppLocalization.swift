import Foundation
import SwiftUI

/// Resolves the app's own text in the language chosen in settings, so a change shows at once
/// instead of at the next launch. With no choice made, the system's language order applies.
enum AppLocalization {
  /// `NSCache` is thread-safe, so sharing it across threads is sound.
  nonisolated(unsafe) private static let bundles = NSCache<NSString, Bundle>()

  /// The localization the saved choice names, or the app bundle itself to follow the system.
  static var bundle: Bundle {
    let language = AppLanguage.stored
    guard language != .system else { return .main }
    if let cached = bundles.object(forKey: language.rawValue as NSString) { return cached }
    guard let path = Bundle.main.path(forResource: language.rawValue, ofType: "lproj"),
      let localized = Bundle(path: path)
    else { return .main }
    bundles.setObject(localized, forKey: language.rawValue as NSString)
    return localized
  }

  /// The locale for numbers, lists and dates, and for SwiftUI's own text lookup.
  static var locale: Locale {
    let language = AppLanguage.stored
    return language == .system ? .autoupdatingCurrent : Locale(identifier: language.rawValue)
  }

  /// Mirrors the active language's reading direction so switching to or from RTL languages takes effect immediately.
  static var layoutDirection: LayoutDirection {
    let code =
      AppLanguage.stored == .system
      ? (Locale.preferredLanguages.first ?? "en")
      : AppLanguage.stored.rawValue
    return Locale.Language(identifier: code).characterDirection == .rightToLeft
      ? .rightToLeft
      : .leftToRight
  }
}
