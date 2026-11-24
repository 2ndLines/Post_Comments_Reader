import Foundation
import UIKit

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
