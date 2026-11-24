import SharedKit
import UIKit
import XCTest

@testable import PostCommentsReader

@MainActor
private final class FakeEngine: BrowserEngine {
  static var alive = 0
  static var teardownCalls = 0
  let hostedView = UIView()
  var onFinish: (() -> Void)?
  var onFail: (() -> Void)?
  var cookiesToReturn: [SiteCookie] = []
  private(set) var loaded: [URL] = []
  init() { Self.alive += 1 }
  func load(_ url: URL) { loaded.append(url) }
  func cookies(forDomain domain: String) async -> [SiteCookie] { cookiesToReturn }
  func teardown() async {
    Self.alive -= 1
    Self.teardownCalls += 1
  }
}

@MainActor
final class InAppBrowserModelTests: XCTestCase {
  private var vault = InMemoryKeychainVault()
  private var sites: KeychainSiteSessionManager!
  private var engines: [FakeEngine] = []

  override func setUp() async throws {
    FakeEngine.alive = 0
    FakeEngine.teardownCalls = 0
    vault = InMemoryKeychainVault()
    sites = KeychainSiteSessionManager(keychain: vault)
    engines = []
  }

  private func makeModel() -> InAppBrowserModel {
    InAppBrowserModel(
      siteSessions: sites, epochMsProvider: { 7 },
      makeEngine: { [unowned self] in
        let engine = FakeEngine()
        engines.append(engine)
        return engine
      })
  }

  private let url = URL(string: "https://example.com/a")!

  func testOnlyOneEngineAliveAtATime() async {
    let model = makeModel()
    await model.open(.originalPost(url))
    await model.open(.help(url))
    XCTAssertEqual(FakeEngine.alive, 1)
    XCTAssertEqual(FakeEngine.teardownCalls, 1)
    await model.close()
    XCTAssertEqual(FakeEngine.alive, 0)
    XCTAssertFalse(model.isOpen)
  }

  func testBackgroundDestroysOnceAndForegroundDoesNotRebuild() async {
    let model = makeModel()
    await model.open(.originalPost(url))
    await model.handleDidEnterBackground()
    XCTAssertEqual(FakeEngine.teardownCalls, 1)
    XCTAssertEqual(model.phase, .closed)
    await model.handleDidEnterBackground()
    XCTAssertEqual(FakeEngine.teardownCalls, 1)
    XCTAssertEqual(engines.count, 1)
  }

  func testLoadFailureIsVisible() async {
    let model = makeModel()
    await model.open(.originalPost(url))
    engines[0].onFail?()
    XCTAssertEqual(model.phase, .failed(BrowserCopy.loadFailed))
    engines[0].onFinish?()
    XCTAssertEqual(model.phase, .loaded)
  }

  func testSiteLoginStoresOnlyThatSiteInKeychainAndClosesBrowser() async throws {
    let model = makeModel()
    var resumed: [String] = []
    model.onSiteLoginStored = { resumed.append($0) }
    await model.open(.siteLogin(domain: "a.com", url: url))
    engines[0].cookiesToReturn = [
      SiteCookie(
        name: "s", value: "v", domain: ".a.com", path: "/", isSecure: true, isHTTPOnly: true)
    ]
    await model.completeSiteLogin()
    let stored = try await vault.loadSecret(accountKey: "cookie.a.com")
    XCTAssertNotNil(stored)
    let listed = await sites.signedInSites()
    XCTAssertEqual(listed.map(\.domain), ["a.com"])
    XCTAssertEqual(resumed, ["a.com"])
    XCTAssertFalse(model.isOpen)
  }

  func testNoCookiesMeansNothingStoredAndMessageShown() async throws {
    let model = makeModel()
    await model.open(.siteLogin(domain: "a.com", url: url))
    await model.completeSiteLogin()
    XCTAssertEqual(model.message, BrowserCopy.noCookies)
    let listed = await sites.signedInSites()
    XCTAssertTrue(listed.isEmpty)
    XCTAssertTrue(model.isOpen)
  }

  func testNonLoginTargetsNeverStoreCookies() async {
    let model = makeModel()
    await model.open(.originalPost(url))
    engines[0].cookiesToReturn = [
      SiteCookie(
        name: "s", value: "v", domain: "a.com", path: "/", isSecure: true, isHTTPOnly: true)
    ]
    await model.completeSiteLogin()
    let listed = await sites.signedInSites()
    XCTAssertTrue(listed.isEmpty)
  }

  func testMessagesNeverEchoCookiesOrLinks() {
    for text in BrowserCopy.allStrings {
      XCTAssertFalse(text.contains("http"))
      XCTAssertFalse(text.lowercased().contains("cookie"))
    }
  }
}
