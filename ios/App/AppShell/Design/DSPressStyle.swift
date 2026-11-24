import SwiftUI

/// Plain press feedback: the 0.97 scale without a background of its own.
struct DSPressStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .scaleEffect(configuration.isPressed ? DSButtonStyle.pressedScale : 1)
      .animation(.easeOut(duration: 0.1), value: configuration.isPressed)
  }
}
