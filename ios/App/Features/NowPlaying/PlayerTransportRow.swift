import SharedKit
import SwiftUI

/// Previous post, previous line, play and pause, next line, next post.
struct PlayerTransportRow: View {
  @ObservedObject var model: NowPlayingViewModel
  let previousPost: PostCardModel?
  let nextPost: PostCardModel?
  let onPlayPost: (PostCardModel) -> Void

  var body: some View {
    HStack(spacing: 0) {
      icon("backward.end", NowPlayingCopy.previousPost, enabled: previousPost != nil) {
        if let previousPost { onPlayPost(previousPost) }
      }
      .padding(.leading, -Self.iconInsetPt)
      Spacer(minLength: 0)
      icon("backward.fill", NowPlayingCopy.previous, enabled: model.hasPreviousLine) {
        await model.previousLine()
      }
      .accessibilityIdentifier("player.prevLineButton")
      Spacer(minLength: 0)
      Button {
        Task { await model.togglePlayPause() }
      } label: {
        Image(systemName: model.display.isPlaying ? "pause.fill" : "play.fill")
          .font(.system(size: 26)).foregroundStyle(DSColor.primaryForeground)
          .frame(width: 64, height: 64).background(DSColor.primary, in: Circle())
          .shadow(color: DSColor.primary.opacity(0.3), radius: 8, y: 4)
      }
      .buttonStyle(DSPressStyle()).disabled(!model.display.controlsEnabled)
      .accessibilityLabel(model.display.isPlaying ? NowPlayingCopy.pause : NowPlayingCopy.play)
      .accessibilityIdentifier("player.playPauseButton")
      Spacer(minLength: 0)
      icon("forward.fill", NowPlayingCopy.next, enabled: model.hasNextLine) {
        await model.nextLine()
      }
      .accessibilityIdentifier("player.nextLineButton")
      Spacer(minLength: 0)
      icon("forward.end", NowPlayingCopy.nextPost, enabled: nextPost != nil) {
        if let nextPost { onPlayPost(nextPost) }
      }
      .padding(.trailing, -Self.iconInsetPt)
    }
    .frame(maxWidth: .infinity)
  }

  /// Empty margin between a 44pt button's edge and its 20pt glyph; cancelled at the row ends so the
  /// glyphs line up with the progress track.
  private static let iconInsetPt: CGFloat = 12

  private func icon(
    _ symbol: String, _ label: String, enabled: Bool = true, _ action: @escaping () async -> Void
  ) -> some View {
    Button {
      Task { await action() }
    } label: {
      Image(systemName: symbol).font(.system(size: 20)).frame(width: 44, height: 44)
        .contentShape(Rectangle())
    }
    .buttonStyle(.plain).foregroundStyle(DSColor.foreground)
    .disabled(!enabled || !model.display.controlsEnabled).opacity(enabled ? 1 : 0.35)
    .accessibilityLabel(label)
  }
}
