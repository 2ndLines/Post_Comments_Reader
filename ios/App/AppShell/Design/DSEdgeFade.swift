import SwiftUI

/// A soft fade-out with a blur at the edge of a scrolling list, so content dissolves instead of cutting off.
struct DSEdgeFade: View {
  var height: CGFloat = 44

  var body: some View {
    ZStack {
      Rectangle().fill(.ultraThinMaterial)
        .mask(LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom))
      LinearGradient(
        colors: [DSColor.background.opacity(0), DSColor.background.opacity(0.85)],
        startPoint: .top, endPoint: .bottom)
    }
    .frame(height: height).allowsHitTesting(false)
  }
}
