import SharedKit
import SwiftUI

struct AppRootView: View {
  @StateObject var model: AppRootModel
  @Environment(\.scenePhase) private var scenePhase
  /// Keeps the mini player in step with the playback core while no player screen is open.
  private let playbackTicker = Timer.publish(every: 0.5, on: .main, in: .common).autoconnect()

  var body: some View {
    Group {
      switch model.phase {
      case .none:
        DSColor.background.ignoresSafeArea()
      case .some(let phase) where phase.isSignedIn:
        mainInterface
      case .some:
        AuthFlowView(model: model.signIn)
      }
    }
    .task { await model.start() }
    .task { await model.notices.refresh() }
    .onChange(of: scenePhase) { newPhase in
      Task {
        if newPhase == .background { await model.browser.handleDidEnterBackground() }
        if newPhase != .inactive {
          await model.siteGated.foregroundScreenChanged(isActive: newPhase == .active)
        }
      }
    }
  }

  private var mainInterface: some View {
    HomeView(
      model: model.home, onAdd: { model.sheet = .addLink }, onSettings: { model.cover = .settings },
      onSearch: { model.sheet = .search }, onNotices: { model.sheet = .notices },
      isMiniPlayerVisible: model.nowPlaying.display.postId != nil
    )
    .safeAreaInset(edge: .bottom) {
      if model.nowPlaying.display.postId != nil {
        MiniPlayerBar(
          model: model.nowPlaying,
          title: model.home.title(forPostId: model.nowPlaying.display.postId),
          onOpen: { model.sheet = .nowPlaying })
      }
    }
    .onReceive(playbackTicker) { _ in Task { await model.nowPlaying.refresh() } }
    .sheet(item: $model.sheet) { sheet in sheetContent(sheet) }
    .fullScreenCover(item: coverBinding) { cover in
      switch cover {
      case .settings:
        SettingsView(model: model.settings, onClose: { model.cover = nil })
          .preferredColorScheme(model.settings.preferredColorScheme)
      case .browser:
        InAppBrowserView(model: model.browser)
      }
    }
    .preferredColorScheme(model.settings.preferredColorScheme)
  }

  private var coverBinding: Binding<RootCover?> {
    Binding(
      get: { model.browser.isOpen ? .browser : model.cover },
      set: { value in
        guard value == nil else { return }
        if model.browser.isOpen {
          Task { await model.browser.close() }
        } else {
          model.cover = nil
        }
      })
  }

  @ViewBuilder private func sheetContent(_ sheet: RootSheet) -> some View {
    let close = { model.sheet = nil }
    switch sheet {
    case .nowPlaying:
      NowPlayingView(
        model: model.nowPlaying,
        postTitle: model.home.title(forPostId: model.nowPlaying.display.postId),
        postBody: model.home.excerpt(forPostId: model.nowPlaying.display.postId),
        onClose: close, onOpenPlaylist: { model.sheet = .playlist })
    case .playlist:
      PlaylistView(
        model: model.playlist, currentPostId: model.nowPlaying.display.postId,
        onPlay: { card in
          model.sheet = nil
          Task { await model.home.playNow(card) }
        },
        onAdd: { model.sheet = .addLink }, onClose: close)
    case .search: SearchSheet(model: model.search, home: model.home, onClose: close)
    case .notices: NoticesSheet(model: model.notices, onClose: close)
    case .addLink: AddLinkView(model: model.addLink, onClose: close)
    }
  }
}
