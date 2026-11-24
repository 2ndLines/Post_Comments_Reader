import SwiftUI

/// Small pill inside a field, e.g. 获取验证码: 36pt tall, primary text on a secondary fill.
struct DSPillStyle: ButtonStyle {
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .dsText(.secondary).fontWeight(.semibold)
      .foregroundStyle(isEnabled ? DSColor.primary : DSColor.mutedForeground)
      .padding(.horizontal, 14).frame(height: 36)
      .background(isEnabled ? DSColor.secondary : .clear, in: Capsule())
      .opacity(configuration.isPressed ? 0.65 : 1)
      .contentShape(Capsule())
  }
}
