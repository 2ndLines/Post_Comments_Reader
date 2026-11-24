import SharedKit
import XCTest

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
final class SettingsViewModelTests: XCTestCase {
  private func make() -> (
    SettingsViewModel, SpyAccount, InMemoryKeychainVault, KeychainSiteSessionManager
  ) {
    let account = SpyAccount()
    let vault = InMemoryKeychainVault()
    let sites = KeychainSiteSessionManager(keychain: vault)
    return (SettingsViewModel(account: account, siteSessions: sites), account, vault, sites)
  }

  func testSectionSetHasNoRemovedItems() {
    XCTAssertFalse(
      SettingsSection.allCases.map(\.title).contains("站点登录"), "site logins live inside 隐私与安全")
    let banned = ["预览锁屏效果", "未收藏帖子保留", "操作提示音", "不额外计时"]
    for text in SettingsCopy.allStrings {
      for word in banned { XCTAssertFalse(text.contains(word), "\(text) contains \(word)") }
    }
    XCTAssertEqual(SettingsSection.allCases.count, 10)
  }

  func testEmptySiteListWhenNoneSignedIn() async {
    let (model, _, _, _) = make()
    await model.refreshSites()
    XCTAssertFalse(model.hasSites)
  }

  func testSiteSignOutClearsOnlyThatSiteAndKeepsAccount() async throws {
    let (model, account, vault, sites) = make()
    try await sites.storeSiteLogin(domain: "a.com", cookiePayload: Data([1]), nowEpochMs: 1)
    try await sites.storeSiteLogin(domain: "b.com", cookiePayload: Data([2]), nowEpochMs: 2)
    await model.refreshSites()
    XCTAssertEqual(Set(model.sites.map(\.domain)), ["a.com", "b.com"])
    let target = try XCTUnwrap(model.sites.first { $0.domain == "a.com" })
    await model.signOutOfSite(target)
    XCTAssertEqual(model.sites.map(\.domain), ["b.com"])
    let goneCookie = try await vault.loadSecret(accountKey: "cookie.a.com")
    let keptCookie = try await vault.loadSecret(accountKey: "cookie.b.com")
    XCTAssertNil(goneCookie)
    XCTAssertEqual(keptCookie, Data([2]))
    let signOuts = await account.signOutCalls
    XCTAssertEqual(signOuts, 0)
  }

  func testEraseNeedsConfirmation() async {
    let (model, account, _, _) = make()
    await model.confirmErase()
    var calls = await account.eraseCalls
    XCTAssertEqual(calls, 0)
    model.requestErase()
    model.cancelErase()
    await model.confirmErase()
    calls = await account.eraseCalls
    XCTAssertEqual(calls, 0)
    model.requestErase()
    await model.confirmErase()
    calls = await account.eraseCalls
    XCTAssertEqual(calls, 1)
  }

  /// Static scan: site login code must not touch databases, user defaults or shared containers.
  func testSiteSessionSourceUsesOnlyKeychainProtocol() throws {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("App/Features/Settings/KeychainSiteSessionManager.swift")
    let source = try String(contentsOf: url, encoding: .utf8)
    for forbidden in ["UserDefaults", "sqlite", "SQLite", "AppGroup", "containerURL"] {
      XCTAssertFalse(source.contains(forbidden), forbidden)
    }
  }
}
