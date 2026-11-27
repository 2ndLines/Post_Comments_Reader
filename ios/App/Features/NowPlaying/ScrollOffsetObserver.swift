import SharedKit
import SwiftUI

/// Reports the scroll offset via the native iOS 18 scroll geometry observer.
struct ScrollOffsetObserver: ViewModifier {
  let onChange: (CGFloat) -> Void

  func body(content: Content) -> some View {
    content.onScrollGeometryChange(
      for: CGFloat.self,
      of: { $0.contentOffset.y + $0.contentInsets.top },
      action: { _, offset in onChange(offset) })
  }
}
