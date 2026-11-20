import Foundation
import WebKit

/// Ephemeral MainActor-confined WKWebView container using nonPersistent data store so injected cookies never touch disk.
@MainActor
public final class SystemWebKitContainer: NSObject, WebPageContainerProtocol {
  private var webView: WKWebView?
  private var dataStore: WKWebsiteDataStore?
  private var navigationContinuation: CheckedContinuation<Void, Error>?

  public override init() {
    let store = WKWebsiteDataStore.nonPersistent()
    let config = WKWebViewConfiguration()
    config.websiteDataStore = store
    let view = WKWebView(frame: .zero, configuration: config)
    self.dataStore = store
    self.webView = view
    super.init()
    view.navigationDelegate = self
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
      if let cookie = HTTPCookie(properties: props) {
        await httpStore.setCookie(cookie)
      }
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
    abortActiveNavigation()
    webView?.navigationDelegate = nil
    webView = nil
  }

  public func purgeWebsiteData() async {
    let types = WKWebsiteDataStore.allWebsiteDataTypes()
    if let store = dataStore {
      await store.removeData(ofTypes: types, modifiedSince: .distantPast)
      dataStore = nil
    }
    await WKWebsiteDataStore.default().removeData(ofTypes: types, modifiedSince: .distantPast)
  }
}

extension SystemWebKitContainer: WKNavigationDelegate {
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
