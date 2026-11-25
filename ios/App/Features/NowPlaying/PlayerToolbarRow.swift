import SwiftUI

/// 倍速, 翻译, 收藏 and 播放列表 under the transport row.
struct PlayerToolbarRow: View {
  @ObservedObject var model: NowPlayingViewModel
  let onOpenPlaylist: () -> Void

  private static let toolbarInsetPt: CGFloat = 8

  var body: some View {
    HStack(spacing: 0) {
      toolbarButton(
        model.rateLabel, tint: DSColor.mutedForeground, reserving: "1.25x", alignment: .leading
      ) {
        await model.cycleRate()
      }
      .accessibilityIdentifier("player.rateButton")
      .padding(.leading, -Self.toolbarInsetPt)
      Spacer(minLength: 0)
      toolbarButton(
        NowPlayingCopy.translate,
        tint: model.isTranslationShown ? DSColor.primary : DSColor.mutedForeground
      ) { model.toggleTranslation() }
      .accessibilityIdentifier("player.translateButton")
      Spacer(minLength: 0)
      toolbarButton(
        model.isFavorite ? NowPlayingCopy.favorited : NowPlayingCopy.favorite,
        tint: model.isFavorite ? DSColor.primary : DSColor.mutedForeground,
        reserving: NowPlayingCopy.favorited
      ) { await model.toggleFavorite() }
      .accessibilityIdentifier("player.favoriteButton")
      Spacer(minLength: 0)
      toolbarButton(NowPlayingCopy.playlistTitle, tint: DSColor.mutedForeground) {
        onOpenPlaylist()
      }
      .accessibilityIdentifier("player.playlistButton")
      .padding(.trailing, -Self.toolbarInsetPt)
    }
  }

  /// `reserving` keeps the button as wide as its longest label so its neighbours never shift.
  private func toolbarButton(
    _ title: String, tint: Color, reserving widest: String? = nil,
    alignment: Alignment = .center, _ action: @escaping () async -> Void
  ) -> some View {
    Button {
      Task { await action() }
    } label: {
      ZStack(alignment: alignment) {
        Text(widest ?? title).dsText(.listRow).hidden()
        Text(title).dsText(.listRow).foregroundStyle(tint)
      }
      .padding(.horizontal, Self.toolbarInsetPt)
      .frame(minHeight: DSButtonStyle.minHeightPt).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }
}
