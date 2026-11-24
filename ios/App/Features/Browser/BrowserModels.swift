import Foundation
import UIKit

/// What the in-app browser was opened for; a closed set so no arbitrary page can claim site-login mode.
enum BrowserTarget: Equatable {
  case originalPost(URL)
  case help(URL)
  case siteLogin(domain: String, url: URL)

  var url: URL {
    switch self {
    case .originalPost(let url), .help(let url), .siteLogin(_, let url): return url
    }
  }
}

/// Same field set as the capture module's cookie payload, so the stored JSON is readable by it.
struct SiteCookie: Codable, Equatable, Sendable {
  let name: String
  let value: String
  let domain: String
  let path: String
  let isSecure: Bool
  let isHTTPOnly: Bool
}

/// One web engine instance. Created per open, destroyed on close or when the app goes to background.
@MainActor
protocol BrowserEngine: AnyObject {
  var hostedView: UIView { get }
  var onFinish: (() -> Void)? { get set }
  var onFail: (() -> Void)? { get set }
  func load(_ url: URL)
  func cookies(forDomain domain: String) async -> [SiteCookie]
  /// Stops loading, drops the page and clears all website data.
  func teardown() async
}

enum BrowserCopy {
  static let loading = "正在打开页面"
  static let loadFailed = "页面加载失败，请稍后重试"
  static let close = "关闭"
  static let finishSiteLogin = "我已登录"
  static let noCookies = "还没有检测到登录状态，请先在页面里登录"
  static let storeFailed = "保存登录状态失败，请稍后重试"
  static let titleOriginal = "原文"
  static let titleHelp = "帮助"
  static let titleSiteLogin = "站点登录"

  static var allStrings: [String] {
    [
      loading, loadFailed, close, finishSiteLogin, noCookies, storeFailed, titleOriginal,
      titleHelp, titleSiteLogin,
    ]
  }
}
