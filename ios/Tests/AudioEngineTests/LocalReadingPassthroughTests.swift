import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

/// The local route reads a post verbatim when its language (any region) is the 播报语言 or a
/// 免译语言, and translates only real language or script changes.
struct LocalReadingPassthroughTests {
  private static func plan(
    detectedLang: String, prefs: LanguagePreferences, translatorPairs: Set<String> = []
  ) async throws -> LocalReadingPlan {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_passthrough_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: InMemoryKeychainVault())
    let post = CanonicalPost(
      postId: "post_p", sourceUrl: "https://example.com/p", sourceDomain: "example.com",
      clientCacheDomain: .publicDomain, detectedSourceLang: detectedLang,
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [
        CanonicalUnit(
          unitId: "u_p", unitKind: .postBody, authorId: "op", isAnonymous: false, parentId: nil,
          rawText: "Body text long enough to be read aloud.")
      ])
    try await postStore.savePost(post, nowEpochMs: 1_763_600_000_000)
    let coordinator = LocalReadingCoordinator(
      postStore: postStore, integrityGate: IntegrityAssertionGate(postStore: postStore),
      speechSynthesizer: MockLocalSpeechSynthesizer(),
      textTranslator: MockLocalTextTranslator(supportedPairs: translatorPairs))
    return try await coordinator.planQueueReading(
      startingPostId: "post_p", candidatePostIds: [], languagePrefs: prefs,
      reason: .clientNetworkDisconnected)
  }

  @Test(arguments: [
    ("en-US", "en-GB", "en-Latn"), ("en", "en-US", "en-Latn"), ("zh-CN", "zh-TW", "zh-Hans"),
  ])
  func spokenLanguageIgnoresRegionButKeepsScript(
    sample: String, sameRegionVariant: String, key: String
  ) {
    #expect(LocalReadingCoordinator.spokenLanguage(of: sample) == key)
    let isSame =
      LocalReadingCoordinator.spokenLanguage(of: sample)
      == LocalReadingCoordinator.spokenLanguage(of: sameRegionVariant)
    #expect(isSame == (key != "zh-Hans"))  // zh-TW is Hant: a different script, not a region
  }

  @Test
  func regionalVariantOfAPassthroughLanguageIsReadVerbatim() async throws {
    // No translation pack at all: had en-GB not matched en-US, the post would be skipped.
    let plan = try await Self.plan(
      detectedLang: "en-GB",
      prefs: LanguagePreferences(targetLang: .zhCn, passthroughLangs: [.enUs]))
    #expect(plan.activePostId == "post_p")
    #expect(plan.lines.count == 1)
    #expect(plan.lines.first?.translateFromLang == nil)
    #expect(plan.lines.first?.languageCode == "en-GB")
  }

  @Test
  func regionalVariantOfTheTargetIsReadVerbatim() async throws {
    let plan = try await Self.plan(
      detectedLang: "en-GB", prefs: LanguagePreferences(targetLang: .enUs, passthroughLangs: []))
    // Without a pack, a mismatch would skip the post and speak only a notice.
    #expect(plan.activePostId == "post_p")
    #expect(plan.lines.first?.translateFromLang == nil)
    #expect(plan.lines.first?.languageCode == "en-GB")
  }

  @Test
  func traditionalChineseIsStillTranslatedForASimplifiedTarget() async throws {
    let plan = try await Self.plan(
      detectedLang: "zh-TW",
      prefs: LanguagePreferences(targetLang: .zhCn, passthroughLangs: [.zhCn]),
      translatorPairs: ["zh-TW->zh-CN"])
    #expect(plan.activePostId == "post_p")
    #expect(plan.lines.first?.translateFromLang == "zh-TW")
    #expect(plan.lines.first?.languageCode == "zh-CN")
  }
}
