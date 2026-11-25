import Foundation
import SharedKit
import Testing
import UIKit
import WebKit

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
@Suite(.serialized)
final class InAppBrowserModelTests {
  private let vault = InMemoryKeychainVault()
  private let sites: KeychainSiteSessionManager
  private var engines: [FakeEngine] = []

  init() {
    FakeEngine.alive = 0
    FakeEngine.teardownCalls = 0
    sites = KeychainSiteSessionManager(keychain: vault)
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

  @Test func `Only one engine alive at a time`() async {
    let model = makeModel()
    await model.open(.originalPost(url))
    await model.open(.help(url))
    #expect(FakeEngine.alive == 1)
    #expect(FakeEngine.teardownCalls == 1)
    await model.close()
    #expect(FakeEngine.alive == 0)
    #expect(!model.isOpen)
  }

  @Test func `Background destroys once and foreground does not rebuild`() async {
    let model = makeModel()
    await model.open(.originalPost(url))
    await model.handleDidEnterBackground()
    #expect(FakeEngine.teardownCalls == 1)
    #expect(model.phase == .closed)
    await model.handleDidEnterBackground()
    #expect(FakeEngine.teardownCalls == 1)
    #expect(engines.count == 1)
  }

  @Test func `Load failure is visible and retry reloads current target`() async {
    let model = makeModel()
    await model.open(.originalPost(url))
    engines[0].onFail?()
    #expect(model.phase == .failed(BrowserCopy.loadFailed))
    await model.retry()
    #expect(model.phase == .loading)
    #expect(engines.count == 2)
    engines[1].onFinish?()
    #expect(model.phase == .loaded)
  }

  @Test func `Site login stores only that site in keychain and closes browser`() async throws {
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
    #expect(stored != nil)
    let listed = await sites.signedInSites()
    #expect(listed.map(\.domain) == ["a.com"])
    #expect(resumed == ["a.com"])
    #expect(!model.isOpen)
  }

  @Test func `No cookies means nothing stored and message shown`() async throws {
    let model = makeModel()
    await model.open(.siteLogin(domain: "a.com", url: url))
    await model.completeSiteLogin()
    #expect(model.message == BrowserCopy.noCookies)
    let listed = await sites.signedInSites()
    #expect(listed.isEmpty)
    #expect(model.isOpen)
  }

  @Test func `Non login targets never store cookies`() async {
    let model = makeModel()
    await model.open(.originalPost(url))
    engines[0].cookiesToReturn = [
      SiteCookie(
        name: "s", value: "v", domain: "a.com", path: "/", isSecure: true, isHTTPOnly: true)
    ]
    await model.completeSiteLogin()
    let listed = await sites.signedInSites()
    #expect(listed.isEmpty)
  }

  @Test func `Messages never echo cookies or links`() {
    for text in BrowserCopy.allStrings {
      #expect(!text.contains("http"))
      #expect(!(text.lowercased().contains("cookie")))
    }
  }

  @Test func `Browser engine configures Safari user agent and inline playback`() {
    let engine = WKBrowserEngine()
    let webView = engine.hostedView as? WKWebView
    let appName = webView?.configuration.applicationNameForUserAgent ?? ""
    #expect(appName.contains("Version/"))
    #expect(appName.contains("Safari/604.1"))
    #expect(webView?.configuration.allowsInlineMediaPlayback == true)
  }

  @Test func `Navigation policy unwraps x-safari redirects and blocks custom app schemes`() {
    let safariRedirect = URL(string: "x-safari-https://redirect.x.com/X?ct=rw-null")
    #expect(
      WKBrowserNavigationPolicy.decision(
        for: safariRedirect, isMainFrame: true, hasTargetFrame: true, remainingSafariUnwraps: 2
      ) == .loadInCurrentWebView(URL(string: "https://redirect.x.com/X?ct=rw-null")!)
    )
    #expect(
      WKBrowserNavigationPolicy.decision(
        for: safariRedirect, isMainFrame: true, hasTargetFrame: true, remainingSafariUnwraps: 0
      ) == .cancel
    )
    #expect(
      WKBrowserNavigationPolicy.decision(
        for: URL(string: "twitter://status?id=1"), isMainFrame: true, hasTargetFrame: true,
        remainingSafariUnwraps: 2
      ) == .cancel
    )
    #expect(
      WKBrowserNavigationPolicy.decision(
        for: URL(string: "https://x.com/X"), isMainFrame: true, hasTargetFrame: false,
        remainingSafariUnwraps: 2
      ) == .loadInCurrentWebView(URL(string: "https://x.com/X")!)
    )
    #expect(
      WKBrowserNavigationPolicy.decision(
        for: URL(string: "about:blank"), isMainFrame: false, hasTargetFrame: true,
        remainingSafariUnwraps: 2
      ) == .allow
    )
  }

  @Test func `Navigation policy ignores benign cancellations but reports real network failures`() {
    let cancelled = NSError(domain: NSURLErrorDomain, code: NSURLErrorCancelled)
    let policyInterrupted = NSError(domain: "WebKitErrorDomain", code: 102)
    let pluginHandled = NSError(domain: "WebKitErrorDomain", code: 204)
    let offline = NSError(domain: NSURLErrorDomain, code: NSURLErrorNotConnectedToInternet)
    let timedOut = NSError(domain: NSURLErrorDomain, code: NSURLErrorTimedOut)

    #expect(!WKBrowserNavigationPolicy.shouldReportFailure(cancelled))
    #expect(!WKBrowserNavigationPolicy.shouldReportFailure(policyInterrupted))
    #expect(!WKBrowserNavigationPolicy.shouldReportFailure(pluginHandled))
    #expect(WKBrowserNavigationPolicy.shouldReportFailure(offline))
    #expect(WKBrowserNavigationPolicy.shouldReportFailure(timedOut))
  }
}
