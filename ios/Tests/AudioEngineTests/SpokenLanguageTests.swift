import Testing

@testable import PostCommentsReader

/// The shared "same language?" rule used by local reading and the 本地朗读语言包 settings list.
struct SpokenLanguageTests {
  @Test(arguments: [
    ("en-US", "en-Latn"), ("en-GB", "en-Latn"), ("en", "en-Latn"), ("zh-CN", "zh-Hans"),
    ("zh-TW", "zh-Hant"), ("zh-Hant", "zh-Hant"), ("ja-JP", "ja-Jpan"), ("ar-SA", "ar-Arab"),
  ])
  func keyIsLanguagePlusScript(code: String, key: String) {
    #expect(SpokenLanguage(code: code).key == key)
  }

  @Test
  func regionVariantsMatchButScriptsDoNot() {
    #expect(SpokenLanguage.code("en-GB", isSpokenIn: ["zh-CN", "en-US"]))
    #expect(SpokenLanguage.code("en", isSpokenIn: ["en-US"]))
    #expect(!SpokenLanguage.code("zh-TW", isSpokenIn: ["zh-CN"]))
    #expect(!SpokenLanguage.code("ja-JP", isSpokenIn: []))
  }
}
