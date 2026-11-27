import Foundation
import WebKit

/// Ephemeral MainActor-confined WKWebView container using nonPersistent data store so injected cookies never touch disk.
@MainActor
public final class SystemWebKitContainer: NSObject, WebPageContainerProtocol {
  private var webView: WKWebView?
  private var dataStore: WKWebsiteDataStore?
  private var navigationContinuation: CheckedContinuation<Void, Error>?
  private var remainingSafariUnwraps = 2

  public override init() {
    let store = WKWebsiteDataStore.nonPersistent()
    let config = WKWebViewConfiguration()
    config.websiteDataStore = store
    let version = ProcessInfo.processInfo.operatingSystemVersion
    config.applicationNameForUserAgent =
      "Version/\(version.majorVersion).\(version.minorVersion) Safari/604.1"
    let view = WKWebView(frame: .zero, configuration: config)
    self.dataStore = store
    self.webView = view
    super.init()
    view.navigationDelegate = self
  }

  public var usesNonPersistentDataStore: Bool {
    get async { !(dataStore?.isPersistent ?? false) }
  }

  public func injectMemoryCookies(_ cookies: [HTTPCookiePayload]) async {
    guard let store = dataStore else { return }
    let httpStore = store.httpCookieStore
    for item in cookies {
      var props: [HTTPCookiePropertyKey: Any] = [
        .name: item.name,
        .value: item.value,
        .domain: item.domain,
        .path: item.path,
      ]
      if item.isSecure {
        props[.secure] = "TRUE"
      }
      if item.isHTTPOnly {
        props[HTTPCookiePropertyKey("HttpOnly")] = "TRUE"
      }
      if let httpCookie = HTTPCookie(properties: props) {
        await httpStore.setCookie(httpCookie)
      }
    }
  }

  public func extractCookies(forDomain domain: String) async -> [HTTPCookiePayload] {
    guard let store = dataStore else { return [] }
    let allCookies = await store.httpCookieStore.allCookies()
    return allCookies.compactMap { cookie in
      guard Self.matchesCookieDomain(cookieDomain: cookie.domain, targetDomain: domain) else {
        return nil
      }
      return HTTPCookiePayload(
        name: cookie.name,
        value: cookie.value,
        domain: cookie.domain,
        path: cookie.path,
        isSecure: cookie.isSecure,
        isHTTPOnly: cookie.isHTTPOnly
      )
    }
  }

  public func loadAndExtractHTML(url: URL, timeoutMs: Int) async throws -> String {
    guard webView != nil else {
      throw IngestError.extractionCancelled
    }

    let timeoutTask = Task { @MainActor [weak self] in
      try await Task.sleep(for: .milliseconds(timeoutMs))
      self?.abortActiveNavigation()
    }
    defer { timeoutTask.cancel() }

    try await withTaskCancellationHandler {
      try await self.awaitNavigation(url: url)
    } onCancel: {
      Task { @MainActor [weak self] in
        self?.abortActiveNavigation()
      }
    }

    try Task.checkCancellation()
    guard let activeView = self.webView else {
      throw IngestError.extractionCancelled
    }
    let rawValue = try await activeView.evaluateJavaScript("document.documentElement.outerHTML")
    guard let html = rawValue as? String else {
      throw IngestError.invalidWebContent
    }
    return html
  }

  private func awaitNavigation(url: URL) async throws {
    guard let activeView = webView else {
      throw IngestError.extractionCancelled
    }
    remainingSafariUnwraps = 2
    try await withCheckedThrowingContinuation { continuation in
      self.navigationContinuation = continuation
      activeView.load(URLRequest(url: url))
    }
  }

  private func abortActiveNavigation() {
    webView?.stopLoading()
    if let continuation = navigationContinuation {
      navigationContinuation = nil
      continuation.resume(throwing: IngestError.extractionCancelled)
    }
  }

  public func cancelAndTeardown() async {
    await resetAndPurgeAllStores()
  }

  public func purgeWebsiteData() async {
    await resetAndPurgeAllStores()
  }

  private func resetAndPurgeAllStores() async {
    abortActiveNavigation()
    webView?.navigationDelegate = nil
    webView = nil
    let types = WKWebsiteDataStore.allWebsiteDataTypes()
    if let store = dataStore {
      dataStore = nil
      for cookie in await store.httpCookieStore.allCookies() {
        await store.httpCookieStore.deleteCookie(cookie)
      }
      await store.removeData(ofTypes: types, modifiedSince: .distantPast)
    }
    await WKWebsiteDataStore.default().removeData(ofTypes: types, modifiedSince: .distantPast)
  }

  nonisolated private static func normalizeCookieDomain(_ raw: String) -> String {
    var normalized = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    while normalized.hasPrefix(".") { normalized.removeFirst() }
    while normalized.hasSuffix(".") { normalized.removeLast() }
    return normalized
  }

  nonisolated private static func matchesCookieDomain(
    cookieDomain: String,
    targetDomain: String
  ) -> Bool {
    let cookieHost = normalizeCookieDomain(cookieDomain)
    let targetHost = normalizeCookieDomain(targetDomain)
    guard !cookieHost.isEmpty, !targetHost.isEmpty else { return false }
    return cookieHost == targetHost
      || targetHost.hasSuffix("." + cookieHost)
      || cookieHost.hasSuffix("." + targetHost)
  }
}

extension SystemWebKitContainer: WKNavigationDelegate {
  nonisolated private static func unwrapSafariSchemeURL(_ url: URL) -> URL? {
    guard let scheme = url.scheme?.lowercased() else { return nil }
    let replacement: String
    switch scheme {
    case "x-safari-https": replacement = "https"
    case "x-safari-http": replacement = "http"
    default: return nil
    }
    var components = URLComponents(url: url, resolvingAgainstBaseURL: false)
    components?.scheme = replacement
    return components?.url
  }

  nonisolated private static func isBenignNavigationInterruption(_ error: Error) -> Bool {
    let nsError = error as NSError
    if nsError.domain == NSURLErrorDomain, nsError.code == NSURLErrorCancelled {
      return true
    }
    return nsError.domain == "WebKitErrorDomain" && (nsError.code == 102 || nsError.code == 204)
  }

  public nonisolated func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
  ) {
    Task { @MainActor in
      guard let url = navigationAction.request.url, let scheme = url.scheme?.lowercased() else {
        decisionHandler(.allow)
        return
      }
      if let unwrapped = Self.unwrapSafariSchemeURL(url), remainingSafariUnwraps > 0 {
        remainingSafariUnwraps -= 1
        decisionHandler(.cancel)
        webView.load(URLRequest(url: unwrapped))
        return
      }
      let allowed: Set<String> = ["http", "https", "about", "blob", "data"]
      decisionHandler(allowed.contains(scheme) ? .allow : .cancel)
    }
  }

  public nonisolated func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    Task { @MainActor in
      if let continuation = self.navigationContinuation {
        self.navigationContinuation = nil
        continuation.resume()
      }
    }
  }

  public nonisolated func webView(
    _ webView: WKWebView,
    didFail navigation: WKNavigation!,
    withError error: Error
  ) {
    guard !Self.isBenignNavigationInterruption(error) else { return }
    Task { @MainActor in
      if let continuation = self.navigationContinuation {
        self.navigationContinuation = nil
        continuation.resume(throwing: error)
      }
    }
  }

  public nonisolated func webView(
    _ webView: WKWebView,
    didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    guard !Self.isBenignNavigationInterruption(error) else { return }
    Task { @MainActor in
      if let continuation = self.navigationContinuation {
        self.navigationContinuation = nil
        continuation.resume(throwing: error)
      }
    }
  }
}

public struct SystemWebKitContainerFactory: WebPageContainerCreating {
  public init() {}

  @MainActor
  public func makeContainer() async -> any WebPageContainerProtocol {
    SystemWebKitContainer()
  }
}
