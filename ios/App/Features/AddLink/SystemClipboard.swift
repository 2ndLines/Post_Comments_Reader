import Foundation
import SharedKit
import UIKit

struct SystemClipboard: ClipboardReading {
  func readText() -> String? { UIPasteboard.general.string }
}
