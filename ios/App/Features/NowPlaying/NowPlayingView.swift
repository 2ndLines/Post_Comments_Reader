import SharedKit
import SwiftUI

/// The full player: header, post body, script lines and the control panel.
struct NowPlayingView: View {
  @ObservedObject var model: NowPlayingViewModel
  let postTitle: String
  let postBody: String
  let onClose: () -> Void
  @ObservedObject var playlist: PlaylistViewModel
  let onPlayPost: (PostCardModel) -> Void
  let onAddLink: () -> Void
  @State private var isBodyExpanded = false
  /// One sheet at a time over the player: playback options or the playlist.
  @State private var activeSheet: PlayerSheet?

  private enum PlayerSheet: Identifiable {
    case options, playlist
    var id: Self { self }
  }
  private let ticker = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

  var body: some View {
    VStack(spacing: 0) {
      header
      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          bodyCard
          if let message = model.display.banner.message { banner(message) }
          Text(StubTranscript.chapterTitle).dsText(.secondary).fontWeight(.medium)
            .foregroundStyle(DSColor.mutedForeground).padding(.horizontal, 4)
          ForEach(model.transcript) { line in
            TranscriptLineView(line: line, isActive: line.id == model.activeLineIndex)
          }
        }
        .padding(.horizontal, 16).padding(.bottom, 16)
      }
      PlayerControlsPanel(model: model, onOpenPlaylist: { activeSheet = .playlist })
    }
    .background(DSColor.background.ignoresSafeArea())
    .task { await model.refresh() }
    .onReceive(ticker) { _ in Task { await model.refresh() } }
    .sheet(item: $activeSheet) { sheet in
      switch sheet {
      case .options:
        PlaybackOptionsView(model: model).padding(.top, 24).presentationDetents([.medium])
      case .playlist:
        PlaylistView(
          model: playlist, currentPostId: model.display.postId,
          onPlay: { card in
            activeSheet = nil
            onPlayPost(card)
          },
          onAdd: onAddLink, onClose: { activeSheet = nil })
      }
    }
  }

  private var header: some View {
    VStack(spacing: 8) {
      Capsule().fill(DSColor.border).frame(width: 36, height: 4).padding(.top, 6)
      HStack {
        DSIconButton(systemName: "chevron.down", label: "收起播放页", action: onClose)
        Spacer()
        Text(StubTranscript.platformName).dsText(.caption).fontWeight(.medium)
          .foregroundStyle(DSColor.mutedForeground)
        Spacer()
        DSIconButton(systemName: "slider.horizontal.3", label: NowPlayingCopy.optionsLabel) {
          activeSheet = .options
        }
      }
      Text(postTitle).dsText(.emphasis).foregroundStyle(DSColor.foreground)
        .lineLimit(2).frame(maxWidth: .infinity, alignment: .leading).padding(.top, 4)
    }
    .padding(.horizontal, 16).padding(.bottom, 8)
  }

  private var bodyCard: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text(postBody).dsText(.input).foregroundStyle(DSColor.foreground)
        .lineLimit(isBodyExpanded ? nil : 3)
      Button {
        isBodyExpanded.toggle()
      } label: {
        HStack(spacing: 4) {
          Text(isBodyExpanded ? HomeCopy.collapseBody : HomeCopy.expandBody)
          Image(systemName: isBodyExpanded ? "chevron.up" : "chevron.down").font(.caption)
        }
        .dsText(.listRow).foregroundStyle(DSColor.primary)
        .frame(minHeight: DSButtonStyle.minHeightPt, alignment: .leading)
      }
    }
    .padding(.horizontal, 16).padding(.top, 12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
  }

  private func banner(_ message: String) -> some View {
    Text(message).dsText(.secondary)
      .foregroundStyle(
        model.display.banner == .integrityHalted ? DSColor.destructive : DSColor.primary
      )
      .padding(12).frame(maxWidth: .infinity, alignment: .leading)
      .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.inset))
  }
}

struct TranscriptLineView: View {
  let line: TranscriptLine
  let isActive: Bool

  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      HStack(spacing: 6) {
        Text(line.speaker).dsText(.secondary).foregroundStyle(
          isActive ? DSColor.primary : DSColor.mutedForeground)
        if isActive {
          Image(systemName: "waveform").font(.caption).foregroundStyle(DSColor.primary)
        }
      }
      Text(line.text).dsText(.input).lineSpacing(3)
        .foregroundStyle(isActive ? DSColor.foreground : DSColor.mutedForeground)
    }
    .padding(16).frame(maxWidth: .infinity, alignment: .leading)
    .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
    .overlay(
      RoundedRectangle(cornerRadius: DSRadius.card)
        .strokeBorder(isActive ? DSColor.primary.opacity(0.45) : .clear, lineWidth: 1.5)
    )
    .padding(.leading, line.role == .reply ? 24 : 0)
  }
}

/// Progress, transport buttons and the 倍速/翻译/收藏/播放列表 row.
struct PlayerControlsPanel: View {
  @ObservedObject var model: NowPlayingViewModel
  let onOpenPlaylist: () -> Void

  var body: some View {
    VStack(spacing: 6) {
      ProgressTrack(fraction: model.progressFraction)
      HStack {
        Text(NowPlayingViewModel.format(milliseconds: model.display.elapsedMs))
        Spacer()
        Text(
          "-"
            + NowPlayingViewModel.format(
              milliseconds: max(0, model.totalDurationMs - model.display.elapsedMs)))
      }
      .dsText(.caption).monospacedDigit().foregroundStyle(DSColor.mutedForeground)
      transport
      Divider()
      toolbar
    }
    .padding(.horizontal, 16).padding(.top, 10).padding(.bottom, 6)
    .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
    .padding(.horizontal, 12).padding(.bottom, 8)
  }

  private var transport: some View {
    HStack {
      icon("backward.end", NowPlayingCopy.previousPost, enabled: false) {}
      icon("gobackward.15", NowPlayingCopy.previous) { await model.previousOrRewind() }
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
      icon("goforward.15", NowPlayingCopy.next) { await model.nextChapter() }
      icon("forward.end", NowPlayingCopy.nextPost, enabled: false) {}
    }
    .frame(maxWidth: .infinity)
  }

  private func icon(
    _ symbol: String, _ label: String, enabled: Bool = true, _ action: @escaping () async -> Void
  ) -> some View {
    Button {
      Task { await action() }
    } label: {
      Image(systemName: symbol).font(.system(size: 20)).frame(width: 44, height: 44)
    }
    .buttonStyle(.plain).foregroundStyle(DSColor.foreground)
    .disabled(!enabled || !model.display.controlsEnabled).opacity(enabled ? 1 : 0.35)
    .accessibilityLabel(label)
  }

  private var toolbar: some View {
    HStack {
      toolbarButton(model.rateLabel, tint: DSColor.mutedForeground) { await model.cycleRate() }
      toolbarButton(
        NowPlayingCopy.translate,
        tint: model.isTranslationShown ? DSColor.primary : DSColor.mutedForeground
      ) { model.toggleTranslation() }
      toolbarButton(
        model.isFavorite ? NowPlayingCopy.favorited : NowPlayingCopy.favorite,
        tint: model.isFavorite ? DSColor.primary : DSColor.mutedForeground
      ) { await model.toggleFavorite() }
      toolbarButton(NowPlayingCopy.playlistTitle, tint: DSColor.mutedForeground) {
        onOpenPlaylist()
      }
    }
  }

  private func toolbarButton(_ title: String, tint: Color, _ action: @escaping () async -> Void)
    -> some View
  {
    Button {
      Task { await action() }
    } label: {
      Text(title).dsText(.listRow).foregroundStyle(tint)
        .frame(maxWidth: .infinity, minHeight: DSButtonStyle.minHeightPt)
    }
    .buttonStyle(.plain)
  }
}

/// Display-only progress bar (the core protocol has no seek).
struct ProgressTrack: View {
  let fraction: Double

  var body: some View {
    GeometryReader { geo in
      ZStack(alignment: .leading) {
        Capsule().fill(DSColor.border).frame(height: 4)
        Capsule().fill(DSColor.primary).frame(width: geo.size.width * fraction, height: 4)
        Circle().fill(DSColor.card).overlay(Circle().stroke(DSColor.primary, lineWidth: 2))
          .frame(width: 14, height: 14).offset(x: max(0, geo.size.width * fraction - 7))
      }
      .frame(maxHeight: .infinity)
    }
    .frame(height: 20).accessibilityHidden(true)
  }
}
