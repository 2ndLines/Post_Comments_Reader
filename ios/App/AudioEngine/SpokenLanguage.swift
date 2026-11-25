import Foundation

/// A language as the listener hears it: language plus script, ignoring region.
///
/// The single rule for "is this the same language?" wherever the app decides whether text must be
/// translated: the local route reading a post verbatim, and the 本地朗读语言包 settings list
/// leaving out languages that never need a pack. "en-US", "en-GB" and a bare "en" are the same
/// spoken language. "zh-CN" (Hans) and "zh-TW" (Hant) are not, because the script differs. The
/// script comes from the maximized identifier, so a code carrying only a region still resolves.
struct SpokenLanguage: Hashable, Sendable, CustomStringConvertible {
  /// "en-Latn", "zh-Hans", "ja-Jpan"...
  let key: String

  init(code: String) {
    let maximal = Locale.Language(identifier: Locale.Language(identifier: code).maximalIdentifier)
    let base = maximal.languageCode?.identifier ?? code.lowercased()
    key = [base, maximal.script?.identifier].compactMap { $0 }.joined(separator: "-")
  }

  var description: String { key }

  /// Whether text in `code` needs no translation for a listener of any of `codes`.
  static func code(_ code: String, isSpokenIn codes: some Sequence<String>) -> Bool {
    Set(codes.map(SpokenLanguage.init(code:))).contains(SpokenLanguage(code: code))
  }
}
