import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

@MainActor
struct QuotaGuideAndFilingViewTests {
  @Test func `Quota usage guide catalog items count and content validity`() {
    let items = QuotaUsageGuideCatalog.items()
    #expect(items.count == 4)
    for item in items {
      #expect(!item.id.isEmpty)
      #expect(!item.title.isEmpty)
      #expect(!item.detail.isEmpty)
    }

    let bannedWords = ["点赞数", "收藏数", "浏览量", "热度", "热榜", "排名", "一楼", "二楼", "层主"]
    for item in items {
      for word in bannedWords {
        #expect(!item.title.contains(word))
        #expect(!item.detail.contains(word))
      }
    }
  }

  @Test func `Quota formatting from millicredits`() {
    #expect(QuotaUsageGuideCatalog.formatCreditsFromMc(0) == "0 点")
    #expect(QuotaUsageGuideCatalog.formatCreditsFromMc(-50) == "0 点")
    #expect(QuotaUsageGuideCatalog.formatCreditsFromMc(1_500) == "1.5 点")
    #expect(QuotaUsageGuideCatalog.formatCreditsFromMc(120_000) == "120 点")
  }

  @Test func `Regional filing visibility and items for CN region`() {
    #expect(RegionBundleProfile.shouldShowAlgorithmFiling(for: .cnRegion) == true)
    let filingItems = RegionBundleProfile.cnAlgorithmFilingItems()
    #expect(!filingItems.isEmpty)

    let bannedWords = ["点赞数", "收藏数", "浏览量", "热度", "热榜", "排名", "一楼", "二楼", "层主"]
    for item in filingItems {
      #expect(!item.id.isEmpty)
      #expect(!item.roleTitle.isEmpty)
      #expect(!item.capabilitySummary.isEmpty)
      #expect(!item.synthesisDisclosure.isEmpty)
      for word in bannedWords {
        #expect(!item.roleTitle.contains(word))
        #expect(!item.capabilitySummary.contains(word))
        #expect(!item.synthesisDisclosure.contains(word))
      }
    }
  }

  @Test func `SettingsViewModel supportCode presentation`() {
    let account = SpyAccountForSupportCode()
    let vault = InMemoryKeychainVault()
    let sites = KeychainSiteSessionManager(keychain: vault)
    let model = SettingsViewModel(account: account, siteSessions: sites)

    model.applyRemoteProfile(
      summary: AccountSummary(
        displayName: "CN User",
        homeRegion: .cnRegion,
        tier: .pro,
        signInMethod: .apple,
        accountIdentifier: "cn_user@apple.com",
        remainingMc: 95_000,
        supportCode: "SUP-CN-8899"
      ),
      remainingQuotaMs: 50_000,
      targetLanguageCode: "zh-CN",
      passthroughLanguageCodes: nil
    )

    #expect(model.summary?.remainingMc == 95_000)
    #expect(model.summary?.supportCode == "SUP-CN-8899")
  }
}

private actor SpyAccountForSupportCode: AccountAuthenticating {
  func currentPhase() async -> AuthPhase { .signedOut }
  nonisolated func phaseUpdates() -> AsyncStream<AuthPhase> { AsyncStream { $0.finish() } }
  func requestEmailCode(email: String) async throws(SignInFailure) -> EmailCodeChallenge {
    throw .networkUnavailable
  }
  func confirmEmailCode(email: String, code: String) async throws(SignInFailure) -> AccountSummary {
    throw .networkUnavailable
  }
  func signInWithApple(credential: AppleSignInCredential) async throws(SignInFailure)
    -> AccountSummary
  { throw .networkUnavailable }
  func signOut() async {}
  func eraseAccountAndLocalData() async throws(AccountErasureFailure) {}
}
