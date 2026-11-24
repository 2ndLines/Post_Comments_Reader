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

  /// The post's first image or video poster, else the platform's initial on a neutral tile.
  @ViewBuilder private func artwork(_ card: PostCardModel) -> some View {
    if card.mediaKind == .none {
      Text(String(PlatformName.display(for: card.sourceDomain).prefix(1)).uppercased())
        .dsText(.cardTitle).foregroundStyle(DSColor.mutedForeground).frame(width: 48, height: 48)
        .background(DSColor.secondary, in: RoundedRectangle(cornerRadius: DSRadius.small))
    } else {
      PostThumbnail(kind: card.mediaKind, width: 48, height: 48)
    }
  }

  /// One post as its own card: artwork, title, a platform chip, and a ring while it is playing.
  private func row(_ card: PostCardModel) -> some View {
    let isCurrent = card.postId == currentPostId
    return Button {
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
            if isCurrent { DSSpeakingWave() }
          }
        }
        Spacer(minLength: 0)
      }
      .padding(12).frame(maxWidth: .infinity)
      .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
      .overlay(
        RoundedRectangle(cornerRadius: DSRadius.card)
          .strokeBorder(isCurrent ? DSColor.primary.opacity(0.45) : .clear, lineWidth: 1.5)
      )
      .contentShape(RoundedRectangle(cornerRadius: DSRadius.card))
    }
    .buttonStyle(.plain)
  }
}
