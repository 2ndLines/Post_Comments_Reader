import SwiftUI

/// Edge-to-edge mini player docked at the bottom, shown while something plays; tapping the title area opens the player.
struct MiniPlayerBar: View {
  @ObservedObject var model: NowPlayingViewModel
  let title: String
  let onOpen: () -> Void

  var body: some View {
    HStack(spacing: 10) {
      Button(action: onOpen) {
        HStack(spacing: 10) {
          Text(
            model.activeSpeakerInitial.isEmpty
              ? String(title.prefix(1)).uppercased() : model.activeSpeakerInitial
          )
          .dsText(.listRow).fontWeight(.semibold)
          .foregroundStyle(DSColor.primary).frame(width: 46, height: 46)
          .background(DSColor.primary.opacity(0.12), in: Circle())
          VStack(alignment: .leading, spacing: 1) {
            Text(title).dsText(.listRow).fontWeight(.semibold).foregroundStyle(DSColor.foreground)
              .lineLimit(1)
            Text(model.miniBarSubtitle).dsText(.caption).foregroundStyle(DSColor.mutedForeground)
          }
          Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(NowPlayingCopy.miniBarOpen)
      .accessibilityIdentifier("miniPlayer.openButton")
      Button {
        Task { await model.togglePlayPause() }
      } label: {
        Image(systemName: model.display.isPlaying ? "pause.fill" : "play.fill")
          .frame(width: 44, height: 44)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(model.display.isPlaying ? NowPlayingCopy.pause : NowPlayingCopy.play)
      .accessibilityIdentifier("miniPlayer.playPauseButton")
      Button {
        Task {
          if model.hasNextLine {
            await model.nextLine()
          } else {
            await model.nextChapter()
          }
        }
      } label: {
        Image(systemName: "forward.fill")
          .frame(width: 44, height: 44)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(NowPlayingCopy.next)
      .accessibilityIdentifier("miniPlayer.nextButton")
    }
    .foregroundStyle(DSColor.foreground)
    .padding(.leading, 16).padding(.trailing, 12).padding(.vertical, 10)
    .frame(maxWidth: .infinity, minHeight: 76)
    .background {
      Color.clear.dsGlass(in: Rectangle(), fallback: DSColor.card).ignoresSafeArea(edges: .bottom)
    }
  }
}
