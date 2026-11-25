import Foundation

/// One source language on the language-pack page, translated into the user's 播报语言.
struct LanguagePackRow: Identifiable, Equatable {
  enum State: Equatable {
    case checking
    case installed
    case downloadable
    case downloading
    case unsupported
  }

  let sourceCode: String
  let title: String
  var state: State
  var id: String { sourceCode }
}

/// Lists the source languages the local route would translate into the target language and
/// tracks each pair's pack status. The view runs the system download prompt and reports back.
@MainActor
final class LanguagePacksViewModel: ObservableObject {
  @Published private(set) var rows: [LanguagePackRow] = []
  @Published private(set) var downloadingSourceCode: String?
  private(set) var targetLanguageCode = ""
  private let provider: any LanguagePackStatusProviding
  private var refreshGeneration = 0

  init(provider: any LanguagePackStatusProviding = SystemLanguagePackStatusProvider()) {
    self.provider = provider
  }

  /// Resets the rows for a target language. Sources in the target's language or a 免译语言's
  /// language (any region: en-US passthrough also hides en-GB), or mapping to the same framework
  /// language as an earlier option, are left out.
  func configure(
    targetLanguageCode: String, passthroughLanguageCodes: Set<String>,
    options: [LanguageOption] = LanguageOption.all
  ) {
    self.targetLanguageCode = targetLanguageCode
    downloadingSourceCode = nil
    rows = Self.sourceOptions(
      targetCode: targetLanguageCode, passthroughCodes: passthroughLanguageCodes, options: options
    ).map { LanguagePackRow(sourceCode: $0.code, title: $0.title, state: .checking) }
  }

  static func sourceOptions(
    targetCode: String, passthroughCodes: Set<String>, options: [LanguageOption]
  ) -> [LanguageOption] {
    let excluded = Set(([targetCode] + passthroughCodes).map(spokenLanguage(of:)))
    var seen: Set<String> = [identity(of: targetCode)]
    return options.filter { option in
      guard !excluded.contains(spokenLanguage(of: option.code)) else { return false }
      return seen.insert(identity(of: option.code)).inserted
    }
  }

  func refresh() async {
    refreshGeneration += 1
    let generation = refreshGeneration
    let target = targetLanguageCode
    for row in rows {
      let status = await provider.status(sourceCode: row.sourceCode, targetCode: target)
      guard generation == refreshGeneration, target == targetLanguageCode,
        let index = rows.firstIndex(where: { $0.sourceCode == row.sourceCode })
      else { return }
      rows[index].state =
        row.sourceCode == downloadingSourceCode ? .downloading : Self.state(for: status)
    }
  }

  /// Marks a downloadable pair as downloading; returns false when nothing should be prompted.
  func requestDownload(sourceCode: String) -> Bool {
    guard downloadingSourceCode == nil,
      let index = rows.firstIndex(where: { $0.sourceCode == sourceCode }),
      rows[index].state == .downloadable
    else { return false }
    downloadingSourceCode = sourceCode
    rows[index].state = .downloading
    return true
  }

  /// Called after the system prompt ends (downloaded, cancelled or failed): re-reads the status.
  func downloadFinished() async {
    if let code = downloadingSourceCode,
      let index = rows.firstIndex(where: { $0.sourceCode == code })
    {
      rows[index].state = .checking
    }
    downloadingSourceCode = nil
    await refresh()
  }

  static func state(for status: LanguagePackStatus) -> LanguagePackRow.State {
    switch status {
    case .installed: return .installed
    case .downloadable: return .downloadable
    case .unsupported: return .unsupported
    }
  }

  private static func identity(of code: String) -> String {
    Locale.Language(identifier: code).minimalIdentifier
  }

  /// Language plus script, ignoring region: "en-US" and "en-GB" match, while "zh-CN" (Hans) and
  /// "zh-TW" (Hant) stay apart. The script comes from the maximized form, so a bare region works.
  static func spokenLanguage(of code: String) -> String {
    let language = Locale.Language(identifier: Locale.Language(identifier: code).maximalIdentifier)
    let base = language.languageCode?.identifier ?? code.lowercased()
    return [base, language.script?.identifier].compactMap { $0 }.joined(separator: "-")
  }
}
