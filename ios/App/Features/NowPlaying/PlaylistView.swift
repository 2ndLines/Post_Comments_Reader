import SharedKit
import SwiftUI

/// The play order behind next and previous: opens at half height, drags up to full height.
struct PlaylistView: View {
  @ObservedObject var model: PlaylistViewModel
  let currentPostId: String?
  let isPlaying: Bool
  let onPlay: (PostCardModel) -> Void
  let onAdd: () -> Void
  let onClose: () -> Void

  var body: some View {
    VStack(spacing: 0) {
      DSSheetHeader(title: NowPlayingCopy.playlistTitle, onClose: onClose)
      ScrollView {
        if model.isEmpty {
          DSEmptyState(
            systemImage: "music.note.list", title: NowPlayingCopy.playlistEmpty,
            actionTitle: HomeCopy.addLabel, action: onAdd)
        } else {
          VStack(spacing: 10) {
            ForEach(model.items) { card in row(card) }
          }
          .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 40)
        }
      }
    }
    .background(DSColor.background.ignoresSafeArea())
    .task { await model.refresh() }
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.hidden)
  }

  @ViewBuilder private func artwork(_ card: PostCardModel) -> some View {
    let platform = PlatformName.display(for: card.sourceDomain)
    Text(String(platform.prefix(1)).uppercased())
      .dsText(.cardTitle).foregroundStyle(DSColor.mutedForeground).frame(width: 48, height: 48)
      .background(DSColor.secondary, in: RoundedRectangle(cornerRadius: DSRadius.small))
  }

  private func row(_ card: PostCardModel) -> some View {
    let isCurrent = card.postId == currentPostId
    return HStack(spacing: 8) {
      Button {
        onPlay(card)
      } label: {
        HStack(spacing: 12) {
          artwork(card)
          VStack(alignment: .leading, spacing: 6) {
            Text(card.title).dsText(.listRow).fontWeight(isCurrent ? .semibold : .medium)
              .foregroundStyle(isCurrent ? DSColor.primary : DSColor.foreground).lineLimit(2)
              .multilineTextAlignment(.leading)
            HStack(spacing: 6) {
              Text(PlatformName.display(for: card.sourceDomain)).dsText(.caption)
                .foregroundStyle(DSColor.mutedForeground).lineLimit(1)
              if isCurrent && isPlaying { DSSpeakingWave() }
            }
          }
          Spacer(minLength: 0)
        }
        .contentShape(Rectangle())
      }
      .buttonStyle(.plain)

      Button {
        Task { await model.remove(card) }
      } label: {
        Image(systemName: "xmark")
          .font(.system(size: 13, weight: .semibold))
          .foregroundStyle(DSColor.mutedForeground)
          .frame(width: 44, height: 44)
          .contentShape(Rectangle())
      }
      .buttonStyle(.plain)
      .accessibilityLabel(NowPlayingCopy.remove)
    }
    .padding(.leading, 12).padding(.trailing, 4).padding(.vertical, 12)
    .frame(maxWidth: .infinity)
    .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
    .overlay(
      RoundedRectangle(cornerRadius: DSRadius.card)
        .strokeBorder(isCurrent ? DSColor.primary.opacity(0.45) : .clear, lineWidth: 1.5)
    )
  }
}
