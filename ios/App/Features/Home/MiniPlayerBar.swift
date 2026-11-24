import SwiftUI

/// Floating mini player shown while something plays; tapping the title area opens the player.
struct MiniPlayerBar: View {
  @ObservedObject var model: NowPlayingViewModel
  let title: String
  let onOpen: () -> Void

  var body: some View {
    HStack(spacing: 10) {
      Button(action: onOpen) {
        HStack(spacing: 10) {
          Text(model.activeSpeakerInitial).dsText(.listRow).fontWeight(.semibold)
            .foregroundStyle(DSColor.primary).frame(width: 40, height: 40)
            .background(DSColor.primary.opacity(0.12), in: Circle())
          VStack(alignment: .leading, spacing: 1) {
            Text(title).dsText(.listRow).fontWeight(.semibold).foregroundStyle(DSColor.foreground)
              .lineLimit(1)
            Text(model.activeSpeaker).dsText(.caption).foregroundStyle(DSColor.mutedForeground)
          }
          Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain).accessibilityLabel(NowPlayingCopy.miniBarOpen)
      Button {
        Task { await model.togglePlayPause() }
      } label: {
        Image(systemName: model.display.isPlaying ? "pause.fill" : "play.fill").frame(
          width: 44, height: 44)
      }
      .buttonStyle(.plain)
      .accessibilityLabel(model.display.isPlaying ? NowPlayingCopy.pause : NowPlayingCopy.play)
      Button {
        Task { await model.nextChapter() }
      } label: {
        Image(systemName: "forward.end.fill").frame(width: 44, height: 44)
      }
      .buttonStyle(.plain).accessibilityLabel(NowPlayingCopy.next)
    }
    .foregroundStyle(DSColor.foreground)
    .padding(.leading, 12).padding(.trailing, 8).frame(minHeight: 60)
    .background(DSColor.card, in: Capsule())
    .shadow(color: .black.opacity(0.1), radius: 12, y: 3)
    .padding(.horizontal, 12).padding(.bottom, 4)
  }
}
