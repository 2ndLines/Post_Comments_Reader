import Foundation
import SharedKit

/// Reads the clipboard only when asked; never on launch or activation.
protocol ClipboardReading: Sendable {
  func readText() -> String?
}
