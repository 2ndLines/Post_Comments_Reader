import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

private actor SpyAccount: AccountAuthenticating {
  private(set) var signOutCalls = 0
  private(set) var eraseCalls = 0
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
  func signOut() async { signOutCalls += 1 }
  func eraseAccountAndLocalData() async throws(AccountErasureFailure) { eraseCalls += 1 }
}

@MainActor
struct SettingsViewModelTests {
  private func make() -> (
    SettingsViewModel, SpyAccount, InMemoryKeychainVault, KeychainSiteSessionManager
  ) {
    let account = SpyAccount()
    let vault = InMemoryKeychainVault()
    let sites = KeychainSiteSessionManager(keychain: vault)
    return (SettingsViewModel(account: account, siteSessions: sites), account, vault, sites)
  }

  @Test func `Section set has no removed items`() {
    #expect(
      !(SettingsSection.allCases.map(\.title).contains("站点登录")), "site logins live inside 隐私与安全")
    let banned = ["预览锁屏效果", "未收藏帖子保留", "操作提示音", "不额外计时"]
    for text in SettingsCopy.allStrings {
      for word in banned { #expect(!text.contains(word), "\(text) contains \(word)") }
    }
    #expect(SettingsSection.allCases.count == 10)
  }

  @Test func `Empty site list when none signed in`() async {
    let (model, _, _, _) = make()
    await model.refreshSites()
    #expect(!model.hasSites)
  }

  @Test func `Site sign out clears only that site and keeps account`() async throws {
    let (model, account, vault, sites) = make()
    try await sites.storeSiteLogin(domain: "a.com", cookiePayload: Data([1]), nowEpochMs: 1)
    try await sites.storeSiteLogin(domain: "b.com", cookiePayload: Data([2]), nowEpochMs: 2)
    await model.refreshSites()
    #expect(Set(model.sites.map(\.domain)) == ["a.com", "b.com"])
    let target = try #require(model.sites.first { $0.domain == "a.com" })
    await model.signOutOfSite(target)
    #expect(model.sites.map(\.domain) == ["b.com"])
    let goneCookie = try await vault.loadSecret(accountKey: "cookie.a.com")
    let keptCookie = try await vault.loadSecret(accountKey: "cookie.b.com")
    #expect(goneCookie == nil)
    #expect(keptCookie == Data([2]))
    let signOuts = await account.signOutCalls
    #expect(signOuts == 0)
  }

  @Test func `Erase needs confirmation`() async {
    let (model, account, _, _) = make()
    await model.confirmErase()
    var calls = await account.eraseCalls
    #expect(calls == 0)
    model.requestErase()
    model.cancelErase()
    await model.confirmErase()
    calls = await account.eraseCalls
    #expect(calls == 0)
    model.requestErase()
    await model.confirmErase()
    calls = await account.eraseCalls
    #expect(calls == 1)
  }

  /// Static scan: site login code must not touch databases, user defaults or shared containers.
  @Test func `Site session source uses only keychain protocol`() throws {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("App/Features/Settings/KeychainSiteSessionManager.swift")
    let source = try String(contentsOf: url, encoding: .utf8)
    for forbidden in ["UserDefaults", "sqlite", "SQLite", "AppGroup", "containerURL"] {
      #expect(!source.contains(forbidden), Comment(rawValue: forbidden))
    }
  }

  @Test func `Storage starts at real zero, measures real bytes, and clears via callbacks`() async {
    let (model, _, _, _) = make()
    #expect(model.cacheUsedMb == 0.0)
    #expect(model.totalUsedMb == 0.0)
    model.onMeasureStorage = {
      StorageUsageSnapshot(audioCacheBytes: 2_097_152, totalLocalBytes: 5_242_880)
    }
    model.onClearAudioCache = {
      StorageUsageSnapshot(audioCacheBytes: 0, totalLocalBytes: 3_145_728)
    }
    await model.refreshStorageUsage()
    #expect(model.cacheUsedMb == 2.0)
    #expect(model.totalUsedMb == 5.0)
    await model.clearAudioCache()
    #expect(model.cacheUsedMb == 0.0)
    #expect(model.totalUsedMb == 3.0)
  }

  @Test func `Account sign-in method, documents, and language options stay accurate`() {
    let (model, _, _, _) = make()
    model.applyRemoteProfile(
      summary: AccountSummary(
        displayName: "Test Bench", homeRegion: .globalRegion, tier: .pro,
        signInMethod: .email, accountIdentifier: "test_bench@gmail.com"),
      remainingQuotaMs: 3_600_000,
      targetLanguageCode: "en-US",
      passthroughLanguageCodes: ["zh-CN"]
    )
    #expect(model.signInMethodTitle == SettingsCopy.signInMethodEmail)
    #expect(model.remainingQuotaMs == 3_600_000)
    for doc in SettingsDocument.allCases {
      #expect(doc.url == nil)
      #expect(!doc.sections.isEmpty)
    }
  }
}
