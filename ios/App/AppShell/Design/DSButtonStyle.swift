import SwiftUI

enum DSButtonVariant {
  case primary, secondary, outline, glass
}

/// Four button variants: 44pt minimum height, full round, 0.97 press scale.
struct DSButtonStyle: ButtonStyle {
  static let minHeightPt: CGFloat = 44
  static let pressedScale: CGFloat = 0.97

  let variant: DSButtonVariant
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .dsText(.input)
      .fontWeight(.semibold)
      .foregroundStyle(foreground)
      .frame(minHeight: Self.minHeightPt)
      .padding(.horizontal, 20)
      .background(background, in: Capsule())
      .overlay(Capsule().strokeBorder(variant == .outline ? DSColor.border : .clear, lineWidth: 1))
      .opacity(isEnabled ? 1 : 0.5)
      .scaleEffect(configuration.isPressed ? Self.pressedScale : 1)
      .animation(.easeOut(duration: 0.1), value: configuration.isPressed)
      .contentShape(Capsule())
  }

  private var foreground: Color {
    variant == .primary ? DSColor.primaryForeground : DSColor.foreground
  }

  private var background: Color {
    switch variant {
    case .primary: return DSColor.primary
    case .secondary: return DSColor.secondary
    case .outline: return .clear
    case .glass: return DSColor.card
    }
  }
}

extension ButtonStyle where Self == DSButtonStyle {
  static func ds(_ variant: DSButtonVariant = .primary) -> DSButtonStyle {
    DSButtonStyle(variant: variant)
  }
}
