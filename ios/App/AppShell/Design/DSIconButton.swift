import SwiftUI

/// Round glass icon button, 44pt: the prototype's `glass` icon variant.
struct DSIconButton: View {
  let systemName: String
  let label: String
  var hasBadge = false
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      Image(systemName: systemName)
        .font(.system(size: 17, weight: .regular))
        .foregroundStyle(DSColor.foreground)
        .frame(width: 44, height: 44)
        .background(DSColor.card, in: Circle())
        .overlay(alignment: .topTrailing) {
          if hasBadge {
            Circle().fill(DSColor.destructive).frame(width: 8, height: 8)
              .overlay(Circle().stroke(DSColor.background, lineWidth: 2))
              .padding(.top, 9).padding(.trailing, 10)
          }
        }
        .shadow(color: .black.opacity(0.06), radius: 6, y: 1)
    }
    .buttonStyle(DSPressStyle())
    .accessibilityLabel(label)
  }
}

/// Plain press feedback: the 0.97 scale without a background of its own.
struct DSPressStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .scaleEffect(configuration.isPressed ? DSButtonStyle.pressedScale : 1)
      .animation(.easeOut(duration: 0.1), value: configuration.isPressed)
  }
}
