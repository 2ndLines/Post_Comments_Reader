import Foundation

extension String {
  /// Looks the text up in the language chosen in settings; use it in place of `String(appLocalized:)`.
  init(appLocalized value: String.LocalizationValue) {
    self.init(localized: value, bundle: AppLocalization.bundle, locale: AppLocalization.locale)
  }
}
