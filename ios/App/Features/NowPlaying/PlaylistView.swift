import SharedKit
import SwiftUI

/// Half-height by default, draggable to full height, swipe down to dismiss.
struct PlaylistView: View {
  @ObservedObject var model: PlaylistViewModel
  let onClose: () -> Void

  var body: some View {
    VStack(spacing: 0) {
      DSSheetHeader(title: NowPlayingCopy.playlistTitle, onClose: onClose)
      if model.isEmpty {
        Text(NowPlayingCopy.playlistEmpty).dsText(.body).foregroundStyle(DSColor.mutedForeground)
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else {
        List(model.items) { card in
          row(card)
            .listRowBackground(DSColor.card)
        }
        .scrollContentBackground(.hidden)
      }
    }
    .background(DSColor.background.ignoresSafeArea())
    .task { await model.refresh() }
    .presentationDetents([.medium, .large])
    .presentationDragIndicator(.visible)
  }

  private func row(_ card: PostCardModel) -> some View {
    HStack {
      VStack(alignment: .leading, spacing: 2) {
        Text(card.title).dsText(.listRow).foregroundStyle(DSColor.foreground).lineLimit(2)
        Text(card.sourceDomain).dsText(.caption).foregroundStyle(DSColor.mutedForeground)
      }
      Spacer()
      Button {
        Task { await model.move(card, by: -1) }
      } label: {
        Image(systemName: "arrow.up")
      }
      .accessibilityLabel(NowPlayingCopy.moveUp)
      Button {
        Task { await model.move(card, by: 1) }
      } label: {
        Image(systemName: "arrow.down")
      }
      .accessibilityLabel(NowPlayingCopy.moveDown)
      Button(role: .destructive) {
        Task { await model.remove(card) }
      } label: {
        Image(systemName: "trash")
      }
      .accessibilityLabel(NowPlayingCopy.remove)
    }
    .buttonStyle(.borderless)
  }
}
