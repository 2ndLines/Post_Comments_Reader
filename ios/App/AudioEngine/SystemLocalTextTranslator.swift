import Foundation
import Translation

/// Injectable iOS 18.0+ offline translation executor protocol so callers can bind a SwiftUI
/// `.translationTask` `TranslationSession` on iOS 18.0+ or inject a deterministic offline model.
public protocol OfflineTranslationExecuting: Sendable {
  func isLanguagePairInstalled(source: Locale.Language, target: Locale.Language) async -> Bool
  func translateInstalled(
    text: String,
    source: Locale.Language,
    target: Locale.Language
  ) async throws -> String
}

/// Closure-backed adapter conforming to `OfflineTranslationExecuting` for iOS 18.0+ offline fallback.
public struct OfflineTranslationExecutor: OfflineTranslationExecuting, Sendable {
  private let availabilityHandler: @Sendable (Locale.Language, Locale.Language) async -> Bool
  private let translateHandler:
    @Sendable (String, Locale.Language, Locale.Language) async throws -> String

  public init(
    isLanguagePairInstalled:
      @escaping @Sendable (Locale.Language, Locale.Language) async -> Bool,
    translate:
      @escaping @Sendable (String, Locale.Language, Locale.Language) async throws -> String
  ) {
    self.availabilityHandler = isLanguagePairInstalled
    self.translateHandler = translate
  }

  public func isLanguagePairInstalled(
    source: Locale.Language,
    target: Locale.Language
  ) async -> Bool {
    await availabilityHandler(source, target)
  }

  public func translateInstalled(
    text: String,
    source: Locale.Language,
    target: Locale.Language
  ) async throws -> String {
    try await translateHandler(text, source, target)
  }
}

/// On-device translation executor backed by Apple's iOS 18.0+ `Translation` framework
/// (`LanguageAvailability` + `TranslationSession(installedSource:target:)` where SDK-available)
/// alongside an optional injectable `OfflineTranslationExecuting` fallback.
public struct SystemLocalTextTranslator: LocalTextTranslating {
  private let fallbackExecutor: (any OfflineTranslationExecuting)?

  public init(fallbackExecutor: (any OfflineTranslationExecuting)? = nil) {
    self.fallbackExecutor = fallbackExecutor
  }

  public func isLanguagePackAvailable(from sourceLang: String, to targetLang: String) async
    -> Bool
  {
    let (source, target) = Self.languages(from: sourceLang, to: targetLang)
    guard source.minimalIdentifier != target.minimalIdentifier else { return false }
    if let fallbackExecutor,
      await fallbackExecutor.isLanguagePairInstalled(source: source, target: target)
    {
      return true
    }
    let status = await LanguageAvailability().status(from: source, to: target)
    guard status == .installed else { return false }
    if #available(iOS 26.0, *) { return true }
    return fallbackExecutor != nil
  }

  public func translate(text: String, from sourceLang: String, to targetLang: String) async throws
    -> String
  {
    let (source, target) = Self.languages(from: sourceLang, to: targetLang)
    guard source.minimalIdentifier != target.minimalIdentifier else {
      throw AudioEngineError.offlineTranslationPackUnavailable(
        sourceLang: sourceLang, targetLang: targetLang)
    }
    if let fallbackExecutor,
      await fallbackExecutor.isLanguagePairInstalled(source: source, target: target)
    {
      do {
        return try await fallbackExecutor.translateInstalled(
          text: text, source: source, target: target)
      } catch {
        throw AudioEngineError.offlineTranslationPackUnavailable(
          sourceLang: sourceLang, targetLang: targetLang)
      }
    }
    if #available(iOS 26.0, *) {
      let session = TranslationSession(installedSource: source, target: target)
      do {
        return try await session.translate(text).targetText
      } catch {
        throw AudioEngineError.offlineTranslationPackUnavailable(
          sourceLang: sourceLang, targetLang: targetLang)
      }
    }
    throw AudioEngineError.offlineTranslationPackUnavailable(
      sourceLang: sourceLang, targetLang: targetLang)
  }

  /// BCP-47 codes as the app stores them ("zh-CN", "en-US", "ja-JP") to framework languages.
  public static func languages(from sourceLang: String, to targetLang: String)
    -> (source: Locale.Language, target: Locale.Language)
  {
    (Locale.Language(identifier: sourceLang), Locale.Language(identifier: targetLang))
  }
}
