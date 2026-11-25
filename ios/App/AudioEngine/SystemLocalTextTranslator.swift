import Foundation
import Translation

/// On-device translation executor backed by Apple's Translation framework.
///
/// It translates only between languages whose packs are already downloaded on the device
/// (`LanguageAvailability.Status.installed`): the local route runs exactly when the cloud cannot be
/// used, often without a network, and a UI-less session cannot ask to download a pack. Anything
/// else reports "pack unavailable", and the local route skips the post with a spoken notice
/// instead of reading foreign text untranslated.
///
/// `TranslationSession(installedSource:target:)` (no SwiftUI view needed) requires iOS 26; on
/// earlier systems every pair is unavailable. The framework is weak-linked by the toolchain, so
/// the app still launches on iOS 16-17, where it does not exist.
///
/// Sessions and availability objects are not `Sendable`: each call creates its own and never lets
/// it escape, so nothing is shared across isolation domains. Text is never logged.
public struct SystemLocalTextTranslator: LocalTextTranslating {
  public init() {}

  public func isLanguagePackAvailable(from sourceLang: String, to targetLang: String) async
    -> Bool
  {
    guard #available(iOS 26.0, *) else { return false }
    let (source, target) = Self.languages(from: sourceLang, to: targetLang)
    guard source.minimalIdentifier != target.minimalIdentifier else { return false }
    return await LanguageAvailability().status(from: source, to: target) == .installed
  }

  public func translate(text: String, from sourceLang: String, to targetLang: String) async throws
    -> String
  {
    guard #available(iOS 26.0, *) else {
      throw AudioEngineError.offlineTranslationPackUnavailable(
        sourceLang: sourceLang, targetLang: targetLang)
    }
    let (source, target) = Self.languages(from: sourceLang, to: targetLang)
    let session = TranslationSession(installedSource: source, target: target)
    do {
      return try await session.translate(text).targetText
    } catch {
      // Pack removed meanwhile, unsupported pair, or unreadable text: the caller skips the line.
      throw AudioEngineError.offlineTranslationPackUnavailable(
        sourceLang: sourceLang, targetLang: targetLang)
    }
  }

  /// BCP-47 codes as the app stores them ("zh-CN", "en-US", "ja-JP") to framework languages.
  static func languages(from sourceLang: String, to targetLang: String)
    -> (source: Locale.Language, target: Locale.Language)
  {
    (Locale.Language(identifier: sourceLang), Locale.Language(identifier: targetLang))
  }
}
