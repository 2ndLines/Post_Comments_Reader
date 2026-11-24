import SwiftUI

struct RowPressStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.background(
      configuration.isPressed ? DSColor.secondary.opacity(0.7) : .clear)
  }
}
