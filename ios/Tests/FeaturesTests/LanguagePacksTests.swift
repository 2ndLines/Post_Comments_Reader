import Foundation
import Testing
import Translation

@testable import PostCommentsReader

private actor FakePackStatusProvider: LanguagePackStatusProviding {
  private var statuses: [String: LanguagePackStatus]
  private(set) var queries: [String] = []

  init(_ statuses: [String: LanguagePackStatus]) { self.statuses = statuses }

  func set(_ status: LanguagePackStatus, for sourceCode: String) { statuses[sourceCode] = status }

  func status(sourceCode: String, targetCode: String) async -> LanguagePackStatus {
    queries.append("\(sourceCode)>\(targetCode)")
    return statuses[sourceCode] ?? .unsupported
  }
}

@MainActor
struct LanguagePacksViewModelTests {
  private let options = [
    LanguageOption(code: "zh-CN", title: "简体中文"),
    LanguageOption(code: "zh-TW", title: "繁体中文"),
    LanguageOption(code: "en-US", title: "英语 美国"),
    LanguageOption(code: "en", title: "英语"),
    LanguageOption(code: "ja-JP", title: "日语"),
    LanguageOption(code: "ko-KR", title: "韩语"),
  ]

  @available(iOS 18.0, *)
  @Test func `Framework status maps to pack status`() {
    #expect(LanguagePackStatus(LanguageAvailability.Status.installed) == .installed)
    #expect(LanguagePackStatus(LanguageAvailability.Status.supported) == .downloadable)
    #expect(LanguagePackStatus(LanguageAvailability.Status.unsupported) == .unsupported)
  }

  @Test func `Pack status maps to row state`() {
    #expect(LanguagePacksViewModel.state(for: .installed) == .installed)
    #expect(LanguagePacksViewModel.state(for: .downloadable) == .downloadable)
    #expect(LanguagePacksViewModel.state(for: .unsupported) == .unsupported)
  }

  @Test func `Rows skip the target, passthrough languages and duplicate languages`() {
    let sources = LanguagePacksViewModel.sourceOptions(
      targetCode: "zh-CN", passthroughCodes: ["zh-TW"], options: options)
    #expect(sources.map(\.code) == ["en-US", "ja-JP", "ko-KR"])
  }

  @Test func `A passthrough language hides every regional variant`() {
    let variants = options + [LanguageOption(code: "en-GB", title: "英语 英国")]
    let sources = LanguagePacksViewModel.sourceOptions(
      targetCode: "zh-CN", passthroughCodes: ["en-US"], options: variants)
    #expect(!sources.contains { $0.code.hasPrefix("en") }, "\(sources.map(\.code))")
    #expect(sources.map(\.code) == ["zh-TW", "ja-JP", "ko-KR"], "Hant stays apart from Hans")
  }

  @Test func `The target language hides its regional variants`() {
    let variants = options + [LanguageOption(code: "en-GB", title: "英语 英国")]
    let sources = LanguagePacksViewModel.sourceOptions(
      targetCode: "en-US", passthroughCodes: [], options: variants)
    #expect(!sources.contains { $0.code.hasPrefix("en") })
    #expect(sources.map(\.code).contains("zh-CN"))
  }

  @Test func `Spoken language keeps Chinese scripts apart and ignores region`() {
    #expect(LanguagePacksViewModel.spokenLanguage(of: "en-US") == "en-Latn")
    #expect(LanguagePacksViewModel.spokenLanguage(of: "en-GB") == "en-Latn")
    #expect(LanguagePacksViewModel.spokenLanguage(of: "zh-CN") == "zh-Hans")
    #expect(LanguagePacksViewModel.spokenLanguage(of: "zh-TW") == "zh-Hant")
  }

  @Test func `Refresh shows each pair's status`() async {
    let provider = FakePackStatusProvider([
      "en-US": .installed, "ja-JP": .downloadable, "ko-KR": .unsupported,
    ])
    let model = LanguagePacksViewModel(provider: provider)
    model.configure(targetLanguageCode: "zh-CN", passthroughLanguageCodes: [], options: options)
    #expect(model.rows.allSatisfy { $0.state == .checking })
    await model.refresh()
    let states = Dictionary(uniqueKeysWithValues: model.rows.map { ($0.sourceCode, $0.state) })
    #expect(states["en-US"] == .installed)
    #expect(states["ja-JP"] == .downloadable)
    #expect(states["ko-KR"] == .unsupported)
    #expect(states["zh-TW"] == .unsupported)
    #expect(await provider.queries.allSatisfy { $0.hasSuffix(">zh-CN") })
  }

  @Test func `Download is offered only for downloadable pairs`() async {
    let provider = FakePackStatusProvider(["en-US": .installed, "ja-JP": .downloadable])
    let model = LanguagePacksViewModel(provider: provider)
    model.configure(targetLanguageCode: "zh-CN", passthroughLanguageCodes: [], options: options)
    await model.refresh()
    #expect(!model.requestDownload(sourceCode: "en-US"))
    #expect(!model.requestDownload(sourceCode: "ko-KR"))
    #expect(model.requestDownload(sourceCode: "ja-JP"))
    #expect(model.rows.first { $0.sourceCode == "ja-JP" }?.state == .downloading)
    #expect(!model.requestDownload(sourceCode: "ja-JP"), "one prompt at a time")
  }

  @Test func `Status is read again after the download prompt ends`() async {
    let provider = FakePackStatusProvider(["ja-JP": .downloadable])
    let model = LanguagePacksViewModel(provider: provider)
    model.configure(targetLanguageCode: "zh-CN", passthroughLanguageCodes: [], options: options)
    await model.refresh()
    #expect(model.requestDownload(sourceCode: "ja-JP"))
    await provider.set(.installed, for: "ja-JP")
    await model.downloadFinished()
    #expect(model.downloadingSourceCode == nil)
    #expect(model.rows.first { $0.sourceCode == "ja-JP" }?.state == .installed)
  }

  @Test func `Cancelled download returns the row to downloadable`() async {
    let provider = FakePackStatusProvider(["ja-JP": .downloadable])
    let model = LanguagePacksViewModel(provider: provider)
    model.configure(targetLanguageCode: "zh-CN", passthroughLanguageCodes: [], options: options)
    await model.refresh()
    #expect(model.requestDownload(sourceCode: "ja-JP"))
    await model.downloadFinished()
    #expect(model.rows.first { $0.sourceCode == "ja-JP" }?.state == .downloadable)
    #expect(model.requestDownload(sourceCode: "ja-JP"), "the user can try again")
  }

  @Test func `Language pack copy says 本地, never 离线`() {
    for text in SettingsCopy.languagePackStrings {
      #expect(!text.contains("离线"), "\(text)")
    }
    #expect(SettingsCopy.localLanguagePacks.contains("本地"))
  }
}
