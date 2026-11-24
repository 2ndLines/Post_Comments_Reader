import SharedKit
import SwiftUI

/// The play order behind next and previous: opens at half height, drags up to full height.
struct PlaylistView: View {
  @ObservedObject var model: PlaylistViewModel
  let currentPostId: String?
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
          VStack(spacing: 0) {
            ForEach(Array(model.items.enumerated()), id: \.element.id) { index, card in
              if index > 0 { Divider().padding(.leading, 76) }
              row(card)
            }
          }
          .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
          .clipShape(RoundedRectangle(cornerRadius: DSRadius.card))
          .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 40)
        }
      }
    }
    .background(DSColor.background.ignoresSafeArea())
    .task { await model.refresh() }
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.hidden)
  }

  /// The post's first image or video poster, else the platform's initial on a neutral tile.
  @ViewBuilder private func artwork(_ card: PostCardModel) -> some View {
    if card.mediaKind == .none {
      Text(String(PlatformName.display(for: card.sourceDomain).prefix(1)).uppercased())
        .dsText(.cardTitle).foregroundStyle(DSColor.foreground).frame(width: 48, height: 48)
        .background(DSColor.secondary, in: RoundedRectangle(cornerRadius: DSRadius.small))
    } else {
      PostThumbnail(kind: card.mediaKind, width: 48, height: 48)
    }
  }

  private func row(_ card: PostCardModel) -> some View {
    let isCurrent = card.postId == currentPostId
    return Button {
      onPlay(card)
    } label: {
      HStack(spacing: 12) {
        artwork(card)
        VStack(alignment: .leading, spacing: 2) {
          Text(card.title).dsText(.listRow).fontWeight(isCurrent ? .semibold : .medium)
            .foregroundStyle(isCurrent ? DSColor.primary : DSColor.foreground).lineLimit(2)
            .multilineTextAlignment(.leading)
          Text(PlatformName.display(for: card.sourceDomain)).dsText(.caption)
            .foregroundStyle(DSColor.mutedForeground).lineLimit(1)
        }
        Spacer(minLength: 0)
        if isCurrent { Image(systemName: "waveform").foregroundStyle(DSColor.primary) }
      }
      .padding(.horizontal, 16).padding(.vertical, 12).frame(minHeight: 72)
      .background(isCurrent ? DSColor.primary.opacity(0.07) : .clear)
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }
}
