import Foundation
import Translation

/// Whether the on-device translation pack for one source → target pair is ready for local reading.
enum LanguagePackStatus: Equatable, Sendable {
  case installed
  case downloadable
  case unsupported

  /// Maps the framework status; `.supported` means the pair works once its pack is downloaded.
  @available(iOS 18.0, *)
  init(_ status: LanguageAvailability.Status) {
    switch status {
    case .installed: self = .installed
    case .supported: self = .downloadable
    case .unsupported: self = .unsupported
    @unknown default: self = .unsupported
    }
  }
}

/// Reports pack status for app language codes ("en-US", "zh-CN").
protocol LanguagePackStatusProviding: Sendable {
  func status(sourceCode: String, targetCode: String) async -> LanguagePackStatus
}

/// Asks Apple's Translation framework. It reports `unsupported` below iOS 26, matching
/// `SystemLocalTextTranslator`, which cannot translate there even with a pack installed.
struct SystemLanguagePackStatusProvider: LanguagePackStatusProviding {
  func status(sourceCode: String, targetCode: String) async -> LanguagePackStatus {
    guard #available(iOS 26.0, *) else { return .unsupported }
    let (source, target) = SystemLocalTextTranslator.languages(from: sourceCode, to: targetCode)
    guard source.minimalIdentifier != target.minimalIdentifier else { return .unsupported }
    return LanguagePackStatus(await LanguageAvailability().status(from: source, to: target))
  }
}
