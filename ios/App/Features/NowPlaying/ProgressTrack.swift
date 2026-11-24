import SharedKit
import SwiftUI

/// Display-only progress bar (the core protocol has no seek).
struct ProgressTrack: View {
  let fraction: Double

  var body: some View {
    GeometryReader { geo in
      ZStack(alignment: .leading) {
        Capsule().fill(DSColor.border).frame(height: 4)
        Capsule().fill(DSColor.primary).frame(width: geo.size.width * fraction, height: 4)
        Circle().fill(DSColor.card).overlay(Circle().stroke(DSColor.primary, lineWidth: 2))
          .frame(width: 14, height: 14).offset(x: max(0, geo.size.width * fraction - 7))
      }
      .frame(maxHeight: .infinity)
    }
    .frame(height: 20).accessibilityHidden(true)
  }
}
