import SwiftUI

/// Large text action used in sheets: 54pt tall, 16pt radius, side by side.
struct DSTextActionStyle: ButtonStyle {
  let isPrimary: Bool

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .dsText(.input).fontWeight(.semibold)
      .foregroundStyle(isPrimary ? DSColor.primaryForeground : DSColor.foreground)
      .frame(maxWidth: .infinity, minHeight: 54)
      .background(
        isPrimary ? DSColor.primary : DSColor.secondary,
        in: RoundedRectangle(cornerRadius: DSRadius.inset)
      )
      .scaleEffect(configuration.isPressed ? DSButtonStyle.pressedScale : 1)
      .animation(.easeOut(duration: 0.1), value: configuration.isPressed)
  }
}
