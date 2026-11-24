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
        AuthFlowView(model: model.signIn).id(language)
      }
    }
    .environment(\.locale, AppLocalization.locale)
    .environment(\.layoutDirection, AppLocalization.layoutDirection)
    .task { await model.start() }
    .task { await model.notices.refresh() }
    .onOpenURL { url in
      Task { await model.handleIncomingURL(url) }
    }
    .onChange(of: scenePhase) { newPhase in
      Task {
        if newPhase == .background { await model.browser.handleDidEnterBackground() }
        if newPhase != .inactive {
          await model.siteGated.foregroundScreenChanged(isActive: newPhase == .active)
        }
        if newPhase == .active {
          await model.handleDidBecomeActive()
        }
      }
    }
  }

  /// Changing the language rebuilds each screen so every string is looked up again.
  private var language: AppLanguage { model.settings.preferences.appLanguage }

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
          title: model.postTitle(forPostId: model.nowPlaying.display.postId),
          onOpen: { model.sheet = .nowPlaying })
      }
    }
    .id(language)
    .onReceive(playbackTicker) { _ in Task { await model.nowPlaying.refresh() } }
    .sheet(item: sheetBinding) { sheet in sheetContent(sheet).id(language) }
    .fullScreenCover(item: coverBinding) { cover in
      switch cover {
      case .settings:
        SettingsView(model: model.settings, onClose: { model.cover = nil }).id(language)
      case .browser:
        InAppBrowserView(model: model.browser).id(language)
      case .nowPlaying:
        nowPlayingView.id(language)
      }
    }
    .onAppear { AppearanceOverride.apply(model.settings.preferredColorScheme) }
    .onChange(of: model.settings.preferredColorScheme) { AppearanceOverride.apply($0) }
  }

  private var coverBinding: Binding<RootCover?> {
    Binding(
      get: {
        if model.sheet == .nowPlaying { return .nowPlaying }
        if model.browser.isOpen { return .browser }
        return model.cover
      },
      set: { value in
        guard value == nil else { return }
        if model.sheet == .nowPlaying {
          model.sheet = nil
        } else if model.browser.isOpen {
          Task { await model.browser.close() }
        } else {
          model.cover = nil
        }
      })
  }

  /// The player is a full-screen cover, so the sheet slot never presents it.
  private var sheetBinding: Binding<RootSheet?> {
    Binding(
      get: { model.sheet == .nowPlaying ? nil : model.sheet },
      set: { model.sheet = $0 })
  }

  private var nowPlayingView: some View {
    NowPlayingView(
      model: model.nowPlaying,
      postTitle: model.postTitle(forPostId: model.nowPlaying.display.postId),
      postBody: model.postBody(forPostId: model.nowPlaying.display.postId),
      postSourceDomain: model.postSourceDomain(forPostId: model.nowPlaying.display.postId),
      onClose: { model.sheet = nil }, playlist: model.playlist,
      onPlayPost: { card in Task { await model.home.playNow(card) } },
      onAddLink: { model.sheet = .addLink },
      onOpenOriginal: { model.openOriginalOfPlayingPost() }, browser: model.browser)
  }

  @ViewBuilder private func sheetContent(_ sheet: RootSheet) -> some View {
    let close = { model.sheet = nil }
    switch sheet {
    case .nowPlaying: EmptyView()
    case .search:
      SearchSheet(
        model: model.search,
        onPlay: { card in Task { await model.home.playNow(card) } },
        onMore: { card in Task { await model.home.openActions(for: card) } },
        onClose: close)
    case .notices: NoticesSheet(model: model.notices, onClose: close)
    case .addLink: AddLinkView(model: model.addLink, onClose: close)
    }
  }
}
