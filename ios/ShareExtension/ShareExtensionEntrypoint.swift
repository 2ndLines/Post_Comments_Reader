import Foundation
import SharedKit

/// Stateless ShareExtension entrypoint skeleton for WBS-B1 (<= 15 MB RAM, zero WebKit, zero SQLite).
@objc(ShareExtensionEntrypoint)
public final class ShareExtensionEntrypoint: NSObject, NSExtensionRequestHandling {
  public func beginRequest(with context: NSExtensionContext) {
    context.completeRequest(returningItems: [], completionHandler: nil)
  }
}
