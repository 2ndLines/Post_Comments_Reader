import SharedKit
import SwiftUI

/// The full player: header, post body, script lines and the control panel.
struct NowPlayingView: View {
  @ObservedObject var model: NowPlayingViewModel
  let postTitle: String
  let postBody: String
  let postSourceDomain: String
  let onClose: () -> Void
  @ObservedObject var playlist: PlaylistViewModel
  let onPlayPost: (PostCardModel) -> Void
  let onAddLink: () -> Void
  let onOpenOriginal: () -> Void
  /// The original page opens over the player, so closing it returns here.
  @ObservedObject var browser: InAppBrowserModel
  var regionCode: RegionCode = RegionBundleProfile.resolveHomeRegion()
  var onSubmitComplaint: ComplaintSubmitHandler?
  var onLoadComplaints: (@Sendable () async throws -> [ClientComplaintRecord])?
  /// One sheet at a time over the player: playback options or the playlist.
  @State private var activeSheet: PlayerSheet?

  private func setHeaderHidden(_ isHidden: Bool) {
    if reduceMotion {
      isHeaderHidden = isHidden
    } else {
      withAnimation(.easeOut(duration: 0.2)) { isHeaderHidden = isHidden }
    }
  }

  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @State private var isHeaderHidden = false
  @State private var lastScrollOffset: CGFloat = 0

  private enum PlayerSheet: Identifiable {
    case options, playlist
    var id: Self { self }
  }

  private var resolvedPlatformName: String {
    if !model.currentPlatformName.isEmpty { return model.currentPlatformName }
    return postSourceDomain.isEmpty ? "" : PlatformName.display(for: postSourceDomain)
  }

  private var resolvedChapterHeading: String {
    model.currentChapterTitle.isEmpty
      ? NowPlayingCopy.defaultChapterHeading : model.currentChapterTitle
  }

  private var showsOriginalAction: Bool {
    let domain = model.currentSourceDomain.isEmpty ? postSourceDomain : model.currentSourceDomain
    return !domain.isEmpty && !PlatformName.isInternalSampleDomain(domain)
  }

  var body: some View {
    VStack(spacing: 0) {
      header
      ScrollViewReader { proxy in
        ScrollView {
          VStack(alignment: .leading, spacing: 12) {
            if let message = model.display.banner.message { banner(message) }
            if let restoredText = model.restoredPlaybackBannerText {
              Button {
                Task { await model.playRestoredPlayback() }
              } label: {
                HStack(spacing: 8) {
                  Image(systemName: "play.circle.fill").foregroundStyle(DSColor.primary)
                  Text(restoredText).dsText(.secondary).foregroundStyle(DSColor.foreground)
                  Spacer(minLength: 0)
                }
                .padding(12)
                .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.inset))
              }
              .buttonStyle(.plain)
            }
            if model.transcript.isEmpty, model.restoredPlaybackBannerText == nil {
              loadingPlaceholder
            } else if !model.transcript.isEmpty {
              ForEach(model.transcript) { line in
                if line.id == 1 { chapterHeading.padding(.top, 12) }
                block(for: line).id(line.id)
              }
            }
          }
          .padding(.horizontal, 16).padding(.bottom, 16)
          .background(
            GeometryReader { geo in
              Color.clear.preference(
                key: ScrollOffsetKey.self,
                value: -geo.frame(in: .named(PlayerScrollSpace.name)).minY)
            }
          )
        }
        .coordinateSpace(name: PlayerScrollSpace.name)
        .modifier(HoldsPlaceOnFold())
        .accessibilityIdentifier("player.scrollView")
        .onPreferenceChange(ScrollOffsetKey.self) { updateCompact(offset: $0) }
        .modifier(ScrollOffsetObserver(onChange: updateCompact(offset:)))
        .onChange(of: model.activeLineIndex) { _, index in
          if model.display.isPlaying { withAnimation { proxy.scrollTo(index, anchor: .center) } }
        }
      }
      .safeAreaInset(edge: .bottom, spacing: 0) {
        PlayerControlsPanel(
          model: model, previousPost: neighbour(offset: -1), nextPost: neighbour(offset: 1),
          onPlayPost: onPlayPost, onOpenPlaylist: { activeSheet = .playlist })
      }
    }
    .background(DSColor.background.ignoresSafeArea())
    .fullScreenCover(
      isPresented: Binding(
        get: { browser.isOpen }, set: { if !$0 { Task { await browser.close() } } })
    ) { InAppBrowserView(model: browser) }
    .task {
      await playlist.refresh()
      await model.refresh()
    }
    .onChange(of: model.display.postId) { _, _ in Task { await playlist.refresh() } }
    .sheet(item: $activeSheet) { sheet in
      switch sheet {
      case .options:
        PlaybackOptionsView(
          model: model,
          onClose: { activeSheet = nil },
          regionCode: regionCode,
          currentTaskId: model.display.postId,
          onSubmitComplaint: onSubmitComplaint,
          onLoadComplaints: onLoadComplaints
        )
      case .playlist:
        PlaylistView(
          model: playlist, currentPostId: model.activePostId,
          isPlaying: model.display.isPlaying,
          onPlay: { card in
            activeSheet = nil
            onPlayPost(card)
          },
          onAdd: onAddLink, onClose: { activeSheet = nil })
      }
    }
  }

  private func updateCompact(offset: CGFloat) {
    let delta = offset - lastScrollOffset
    lastScrollOffset = offset
    if !isHeaderHidden, offset > 48, delta > 0 {
      setHeaderHidden(true)
    } else if isHeaderHidden, offset < 8 || delta < -12 {
      setHeaderHidden(false)
    }
  }

  private func neighbour(offset: Int) -> PostCardModel? {
    guard let index = playlist.items.firstIndex(where: { $0.postId == model.activePostId })
    else { return nil }
    let target = index + offset
    return playlist.items.indices.contains(target) ? playlist.items[target] : nil
  }

  private var header: some View {
    VStack(spacing: 8) {
      HStack {
        DSIconButton(
          systemName: "chevron.down", label: String(appLocalized: "收起播放页"), action: onClose
        )
        .accessibilityIdentifier("player.closeButton")
        Spacer()
        Text(resolvedPlatformName).dsText(.caption).fontWeight(.medium)
          .foregroundStyle(DSColor.mutedForeground).lineLimit(1).frame(maxWidth: .infinity)
        Spacer()
        DSIconButton(systemName: "slider.horizontal.3", label: NowPlayingCopy.optionsLabel) {
          activeSheet = .options
        }
        .accessibilityIdentifier("player.optionsButton")
      }
      if !isHeaderHidden {
        Text(postTitle).dsText(.emphasis).foregroundStyle(DSColor.foreground)
          .lineLimit(2).frame(maxWidth: .infinity, alignment: .leading).padding(.top, 4)
          .transition(reduceMotion ? .opacity : .opacity.combined(with: .move(edge: .top)))
      }
    }
    .padding(.horizontal, 16).padding(.bottom, 8)
  }

  private var chapterHeading: some View {
    Text(resolvedChapterHeading).dsText(.secondary).fontWeight(.medium)
      .foregroundStyle(DSColor.mutedForeground).padding(.horizontal, 4)
      .frame(maxWidth: .infinity, alignment: .leading)
  }

  private var loadingPlaceholder: some View {
    HStack(spacing: 10) {
      if model.isPlaybackFailed {
        Image(systemName: "exclamationmark.circle").foregroundStyle(DSColor.mutedForeground)
          .accessibilityHidden(true)
      } else {
        ProgressView()
      }
      Text(
        model.isPlaybackFailed ? NowPlayingCopy.playbackFailed : NowPlayingCopy.loadingTranscript
      )
      .dsText(.secondary)
      .foregroundStyle(DSColor.mutedForeground)
    }
    .padding(16).frame(maxWidth: .infinity, alignment: .leading)
    .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
  }

  @ViewBuilder private func block(for line: TranscriptLine) -> some View {
    let isActive = line.id == model.activeLineIndex
    let isSpeaking = isActive && model.display.isPlaying
    if line.role == .postBody {
      PostBodyBlockView(
        author: line.speaker, text: line.text.isEmpty ? postBody : line.text, isActive: isActive,
        isSpeaking: isSpeaking, isAwaitingAudio: model.isAwaitingAudio(line),
        sourceText: line.sourceText, showsSource: model.isTranslationShown,
        onSelect: { Task { await model.selectLine(line) } },
        onOpenOriginal: showsOriginalAction ? onOpenOriginal : nil)
    } else {
      TranscriptLineView(
        line: line, isActive: isActive, isSpeaking: isSpeaking,
        isAwaitingAudio: model.isAwaitingAudio(line), showsSource: model.isTranslationShown,
        onSelect: { Task { await model.selectLine(line) } })
    }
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
