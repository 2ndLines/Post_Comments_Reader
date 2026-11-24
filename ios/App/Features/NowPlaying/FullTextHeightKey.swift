import SwiftUI

/// The height of a text laid out without a line limit, used to decide whether it needs 展开全文.
struct FullTextHeightKey: PreferenceKey {
  static let defaultValue: CGFloat = 0
  static func reduce(value: inout CGFloat, nextValue: () -> CGFloat) {
    value = max(value, nextValue())
  }
}
