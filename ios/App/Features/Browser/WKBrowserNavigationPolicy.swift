import Foundation

/// Navigation and error-filtering policy for the in-app WKWebView so modern sites like X.com
/// do not bounce into non-HTTP app/Safari redirect schemes or fail on benign cancellations.
enum WKBrowserNavigationPolicy: Sendable {
  enum Decision: Equatable, Sendable {
    case allow
    case cancel
    case loadInCurrentWebView(URL)
  }

  static let maxSafariSchemeUnwraps = 2

  private static let allowedWebSchemes: Set<String> = ["http", "https"]
  private static let allowedInternalSchemes: Set<String> = ["about", "blob", "data"]
  private static let webKitErrorDomain = "WebKitErrorDomain"
  private static let webKitFrameLoadInterruptedByPolicyChange = 102
  private static let webKitPluginHandledLoad = 204

  /// Appends a Mobile Safari token to WKWebView's default User-Agent so sites like x.com
  /// render the mobile web experience instead of 302-redirecting to `x-safari-https://`.
  static var safariUserAgentApplicationName: String {
    let version = ProcessInfo.processInfo.operatingSystemVersion
    return "Version/\(version.majorVersion).\(version.minorVersion) Safari/604.1"
  }

  static func unwrapSafariSchemeURL(_ url: URL) -> URL? {
    guard let scheme = url.scheme?.lowercased() else { return nil }
    let targetScheme: String
    switch scheme {
    case "x-safari-https":
      targetScheme = "https"
    case "x-safari-http":
      targetScheme = "http"
    default:
      return nil
    }
    var components = URLComponents(url: url, resolvingAgainstBaseURL: false)
    components?.scheme = targetScheme
    return components?.url
  }

  static func decision(
    for url: URL?,
    isMainFrame: Bool,
    hasTargetFrame: Bool,
    remainingSafariUnwraps: Int
  ) -> Decision {
    guard let url, let scheme = url.scheme?.lowercased() else {
      return .allow
    }
    if let unwrapped = unwrapSafariSchemeURL(url) {
      let canRewrite = (isMainFrame || !hasTargetFrame) && remainingSafariUnwraps > 0
      return canRewrite ? .loadInCurrentWebView(unwrapped) : .cancel
    }
    if allowedWebSchemes.contains(scheme) {
      return hasTargetFrame ? .allow : .loadInCurrentWebView(url)
    }
    return allowedInternalSchemes.contains(scheme) ? .allow : .cancel
  }

  static func shouldReportFailure(_ error: any Error) -> Bool {
    let nsError = error as NSError
    if nsError.domain == NSURLErrorDomain, nsError.code == NSURLErrorCancelled {
      return false
    }
    if nsError.domain == webKitErrorDomain,
      nsError.code == webKitFrameLoadInterruptedByPolicyChange
        || nsError.code == webKitPluginHandledLoad
    {
      return false
    }
    return true
  }
}
