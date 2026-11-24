import SwiftUI

extension View {
  /// Liquid Glass on iOS 26 and later; a blurred material (or the given fill) before that.
  @ViewBuilder
  func dsGlass<S: Shape>(
    in shape: S, tint: Color? = nil, isInteractive: Bool = false, fallback: Color? = nil
  ) -> some View {
    if #available(iOS 26.0, *) {
      let base: Glass = tint.map { Glass.regular.tint($0) } ?? Glass.regular
      self.glassEffect(isInteractive ? base.interactive() : base, in: shape)
    } else if let fallback {
      self.background(fallback, in: shape)
    } else {
      self.background(.ultraThinMaterial, in: shape)
    }
  }
}
