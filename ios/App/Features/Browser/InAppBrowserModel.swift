import Combine
import Foundation
import SharedKit

@MainActor
final class InAppBrowserModel: ObservableObject {
  enum Phase: Equatable {
    case closed
    case loading
    case loaded
    case failed(String)
  }

  @Published private(set) var phase: Phase = .closed
  @Published private(set) var target: BrowserTarget?
  @Published private(set) var message: String?
  private(set) var engine: (any BrowserEngine)?
  /// Called after a site login has been stored, so site-gated captures can resume (ticket 13).
  var onSiteLoginStored: (String) -> Void = { _ in }
  /// Called when a site-login page is closed or destroyed without a login being stored.
  var onSiteLoginAbandoned: (String) -> Void = { _ in }

  private let siteSessions: any SiteSessionManaging
  private let epochMsProvider: @Sendable () -> Int64
  private let makeEngine: @MainActor () -> any BrowserEngine

  init(
    siteSessions: any SiteSessionManaging, epochMsProvider: @escaping @Sendable () -> Int64,
    makeEngine: @escaping @MainActor () -> any BrowserEngine
  ) {
    self.siteSessions = siteSessions
    self.epochMsProvider = epochMsProvider
    self.makeEngine = makeEngine
  }

  var isOpen: Bool { phase != .closed }

  /// At most one engine exists at a time: opening again destroys the previous one first.
  func open(_ next: BrowserTarget) async {
    await destroyEngine()
    let created = makeEngine()
    created.onFinish = { [weak self] in self?.phase = .loaded }
    created.onFail = { [weak self] in self?.phase = .failed(BrowserCopy.loadFailed) }
    engine = created
    target = next
    message = nil
    phase = .loading
    created.load(next.url)
  }

  func retry() async {
    guard let current = target else { return }
    await open(current)
  }

  func close() async {
    if case .siteLogin(let domain, _) = target { onSiteLoginAbandoned(domain) }
    await finish()
  }

  private func finish() async {
    await destroyEngine()
    target = nil
    phase = .closed
    message = nil
  }

  /// Entering the background destroys the page and clears its data; coming back never rebuilds it.
  func handleDidEnterBackground() async { await close() }

  func completeSiteLogin() async {
    guard case .siteLogin(let domain, _) = target, let engine else { return }
    let cookies = await engine.cookies(forDomain: domain)
    guard !cookies.isEmpty, let payload = try? JSONEncoder().encode(cookies) else {
      message = BrowserCopy.noCookies
      return
    }
    do {
      try await siteSessions.storeSiteLogin(
        domain: domain, cookiePayload: payload, nowEpochMs: epochMsProvider())
    } catch {
      message = BrowserCopy.storeFailed
      return
    }
    onSiteLoginStored(domain)
    await finish()
  }

  private func destroyEngine() async {
    guard let engine else { return }
    self.engine = nil
    engine.onFinish = nil
    engine.onFail = nil
    await engine.teardown()
  }
}
