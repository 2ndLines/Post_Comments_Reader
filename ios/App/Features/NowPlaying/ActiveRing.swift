import SwiftUI

/// The blue outline around the transcript block that is being read aloud.
func activeRing(_ isActive: Bool) -> some View {
  RoundedRectangle(cornerRadius: DSRadius.card)
    .strokeBorder(isActive ? DSColor.primary.opacity(0.45) : .clear, lineWidth: 1.5)
}
