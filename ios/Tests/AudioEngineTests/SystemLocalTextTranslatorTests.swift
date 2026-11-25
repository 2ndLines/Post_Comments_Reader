import Foundation
import Testing
import Translation

@testable import PostCommentsReader

/// Real Translation framework. On the iOS 27 simulator it lists 21 supported languages yet reports
/// every pair `unsupported` (observed 2026-11-24), so actual translation is verified on a device.
/// These tests cover what holds everywhere: app codes map to languages the framework lists,
/// "available" means an installed pack, and a missing pack fails cleanly (no hang, no source text).
struct SystemLocalTextTranslatorTests {
  @Test
  func appLanguageCodesMapToFrameworkLanguages() {
    let (source, target) = SystemLocalTextTranslator.languages(from: "en-US", to: "zh-CN")
    #expect(source.languageCode?.identifier == "en")
    #expect(target.languageCode?.identifier == "zh")
    #expect(target.region?.identifier == "CN")
  }

  @Test
  func sameLanguageIsNeverOfferedForTranslation() async {
    #expect(await !SystemLocalTextTranslator().isLanguagePackAvailable(from: "zh-CN", to: "zh-CN"))
  }

  @Test
  func availabilityMeansInstalledAndMissingPacksFailCleanly() async throws {
    guard #available(iOS 26.0, *) else { return }
    let translator = SystemLocalTextTranslator()
    let (source, target) = SystemLocalTextTranslator.languages(from: "en-US", to: "zh-CN")
    let availability = LanguageAvailability()
    let supported = Set(await availability.supportedLanguages.map(\.maximalIdentifier))
    #expect(supported.contains(source.maximalIdentifier))  // en-US -> en-Latn-US
    #expect(supported.contains(target.maximalIdentifier))  // zh-CN -> zh-Hans-CN
    let status = await availability.status(from: source, to: target)
    let isAvailable = await translator.isLanguagePackAvailable(from: "en-US", to: "zh-CN")
    #expect(isAvailable == (status == .installed))

    let started = Date()
    do {
      let translated = try await translator.translate(
        text: "Good morning, this is a test.", from: "en-US", to: "zh-CN")
      #expect(isAvailable)
      #expect(translated != "Good morning, this is a test.")
    } catch let error as AudioEngineError {
      #expect(!isAvailable)  // only an uninstalled pack may fail here
      #expect(error == .offlineTranslationPackUnavailable(sourceLang: "en-US", targetLang: "zh-CN"))
    }
    #expect(Date().timeIntervalSince(started) < 20)
  }
}
