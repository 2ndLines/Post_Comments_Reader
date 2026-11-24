import SwiftUI

struct DSTextModifier: ViewModifier {
  let style: DSTextStyle
  @ScaledMetric private var sizePt: CGFloat
  @ScaledMetric private var lineHeightPt: CGFloat

  init(style: DSTextStyle) {
    self.style = style
    _sizePt = ScaledMetric(wrappedValue: style.spec.sizePt, relativeTo: style.spec.relativeTo)
    _lineHeightPt = ScaledMetric(
      wrappedValue: style.spec.lineHeightPt, relativeTo: style.spec.relativeTo)
  }

  func body(content: Content) -> some View {
    content
      .font(.system(size: sizePt, weight: style.spec.weight))
      .lineSpacing(max(0, lineHeightPt - sizePt * 1.2))
  }
}
