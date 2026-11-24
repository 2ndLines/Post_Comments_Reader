import SharedKit
import SwiftUI

/// Reports the scroll offset: the native API on iOS 18 and later, the preference above before that.
struct ScrollOffsetObserver: ViewModifier {
  let onChange: (CGFloat) -> Void

  func body(content: Content) -> some View {
    if #available(iOS 18.0, *) {
      content.onScrollGeometryChange(
        for: CGFloat.self,
        of: { $0.contentOffset.y + $0.contentInsets.top },
        action: { _, offset in onChange(offset) })
    } else {
      content
    }
  }
}
