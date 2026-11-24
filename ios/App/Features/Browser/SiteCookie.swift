import Foundation
import UIKit

/// Same field set as the capture module's cookie payload, so the stored JSON is readable by it.
struct SiteCookie: Codable, Equatable, Sendable {
  let name: String
  let value: String
  let domain: String
  let path: String
  let isSecure: Bool
  let isHTTPOnly: Bool
}
