import SharedKit
import SwiftUI

/// Stand-in for the post's first image or video poster, 80x60.
struct PostThumbnail: View {
  let kind: PostMediaKind
  var width: CGFloat = 80
  var height: CGFloat = 60

  var body: some View {
    RoundedRectangle(cornerRadius: DSRadius.small)
      .fill(
        LinearGradient(
          colors: [DSColor.primary.opacity(0.85), DSColor.primary.opacity(0.35)],
          startPoint: .topLeading, endPoint: .bottomTrailing)
      )
      .frame(width: width, height: height)
      .overlay {
        if kind == .video {
          Image(systemName: "play.fill").font(.system(size: 13)).foregroundStyle(.white)
            .frame(width: 28, height: 28).background(.black.opacity(0.45), in: Circle())
        } else {
          Image(systemName: "photo").foregroundStyle(.white.opacity(0.85))
        }
      }
      .accessibilityHidden(true)
  }
}
