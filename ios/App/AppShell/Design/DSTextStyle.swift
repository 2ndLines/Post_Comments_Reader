import SwiftUI

/// The eleven text styles of the design table; sizes scale with Dynamic Type.
enum DSTextStyle: CaseIterable {
  case marketingTitle, homeTab, emphasis, barTitle, cardTitle, input
  case listRow, body, secondary, caption, badge

  struct Spec: Equatable {
    let sizePt: CGFloat
    let lineHeightPt: CGFloat
    let weight: Font.Weight
    let relativeTo: Font.TextStyle
  }

  var spec: Spec {
    switch self {
    case .marketingTitle:
      return Spec(sizePt: 28, lineHeightPt: 34, weight: .bold, relativeTo: .title)
    case .homeTab: return Spec(sizePt: 22, lineHeightPt: 28, weight: .bold, relativeTo: .title2)
    case .emphasis:
      return Spec(sizePt: 20, lineHeightPt: 25, weight: .semibold, relativeTo: .title3)
    case .barTitle, .cardTitle:
      return Spec(sizePt: 17, lineHeightPt: 22, weight: .semibold, relativeTo: .headline)
    case .input: return Spec(sizePt: 16, lineHeightPt: 22, weight: .regular, relativeTo: .body)
    case .listRow:
      return Spec(sizePt: 15, lineHeightPt: 20, weight: .medium, relativeTo: .subheadline)
    case .body:
      return Spec(sizePt: 14, lineHeightPt: 20, weight: .regular, relativeTo: .subheadline)
    case .secondary:
      return Spec(sizePt: 13, lineHeightPt: 18, weight: .regular, relativeTo: .footnote)
    case .caption: return Spec(sizePt: 12, lineHeightPt: 16, weight: .regular, relativeTo: .caption)
    case .badge: return Spec(sizePt: 11, lineHeightPt: 14, weight: .semibold, relativeTo: .caption2)
    }
  }
}

private struct DSTextModifier: ViewModifier {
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

extension View {
  func dsText(_ style: DSTextStyle) -> some View {
    modifier(DSTextModifier(style: style))
  }
}
