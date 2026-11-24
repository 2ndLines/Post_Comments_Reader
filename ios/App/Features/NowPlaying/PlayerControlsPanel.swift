import SharedKit
import SwiftUI

/// Progress, transport buttons and the 倍速/翻译/收藏/播放列表 row.
struct PlayerControlsPanel: View {
  @ObservedObject var model: NowPlayingViewModel
  let previousPost: PostCardModel?
  let nextPost: PostCardModel?
  let onPlayPost: (PostCardModel) -> Void
  let onOpenPlaylist: () -> Void

  var body: some View {
    VStack(spacing: 6) {
      PlayerProgressSection(clock: model.clock, totalDurationMs: model.totalDurationMs)
      PlayerTransportRow(
        model: model, previousPost: previousPost, nextPost: nextPost, onPlayPost: onPlayPost)
      Divider()
      PlayerToolbarRow(model: model, onOpenPlaylist: onOpenPlaylist)
    }
    .padding(.horizontal, 16).padding(.top, 10).padding(.bottom, 6)
    .frame(maxWidth: .infinity)
    .background {
      Color.clear.dsGlass(in: Rectangle(), fallback: DSColor.card).ignoresSafeArea(edges: .bottom)
    }
    .overlay(alignment: .top) { DSEdgeFade(height: 48).offset(y: -48) }
  }
}
