import UIKit
import WebKit

/// Real engine: a non-persistent WKWebView, so nothing a page stores survives teardown.
@MainActor
final class WKBrowserEngine: NSObject, BrowserEngine, WKNavigationDelegate {
  private let webView: WKWebView
  var onFinish: (() -> Void)?
  var onFail: (() -> Void)?
  var hostedView: UIView { webView }

  override init() {
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = .nonPersistent()
    webView = WKWebView(frame: .zero, configuration: configuration)
    super.init()
    webView.navigationDelegate = self
  }

  func load(_ url: URL) { webView.load(URLRequest(url: url)) }

  func cookies(forDomain domain: String) async -> [SiteCookie] {
    let all = await webView.configuration.websiteDataStore.httpCookieStore.allCookies()
    let bare = domain.hasPrefix(".") ? String(domain.dropFirst()) : domain
    return all.filter { $0.domain == bare || $0.domain.hasSuffix(".\(bare)") }
      .map {
        SiteCookie(
          name: $0.name, value: $0.value, domain: $0.domain, path: $0.path, isSecure: $0.isSecure,
          isHTTPOnly: $0.isHTTPOnly)
      }
  }

  func teardown() async {
    webView.stopLoading()
    webView.navigationDelegate = nil
    let store = webView.configuration.websiteDataStore
    let types = WKWebsiteDataStore.allWebsiteDataTypes()
    await store.removeData(ofTypes: types, modifiedSince: .distantPast)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) { onFinish?() }

  func webView(
    _ webView: WKWebView, didFail navigation: WKNavigation!, withError error: any Error
  ) { onFail?() }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: any Error
  ) { onFail?() }
}
