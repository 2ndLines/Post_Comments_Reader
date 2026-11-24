import SwiftUI

/// Intro illustrations built from app pieces rather than images (prototype `ShareArt` / `VoicesArt` / `TranslateArt`).
enum IntroArt {
  static func view(for page: Int) -> some View {
    Group {
      switch page {
      case 0: ShareArt()
      case 1: VoicesArt()
      default: TranslateArt()
      }
    }
    .frame(width: 248)
    .accessibilityHidden(true)
  }
}
