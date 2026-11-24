import SharedKit
import SwiftUI

struct CardPressStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.background(
      configuration.isPressed ? DSColor.secondary.opacity(0.4) : .clear)
  }
}
