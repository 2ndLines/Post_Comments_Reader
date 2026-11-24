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
        .dsGlass(in: Circle(), isInteractive: true, fallback: DSColor.card)
        .overlay(alignment: .topTrailing) {
          if hasBadge {
            Circle().fill(DSColor.destructive).frame(width: 8, height: 8)
              .overlay(Circle().stroke(DSColor.background, lineWidth: 2))
              .padding(.top, 9).padding(.trailing, 10)
          }
        }
    }
    .buttonStyle(DSPressStyle())
    .accessibilityLabel(label)
  }
}
