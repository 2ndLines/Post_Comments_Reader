import Combine
import SharedKit
import SwiftUI

/// Follows the authentication phase: signed out stays in the sign-in flow, signed in shows the main interface.
@MainActor
final class AppRootModel: ObservableObject {
  /// nil until the stored session has been read, so a signed-in user never sees the sign-in flow flash.
  @Published private(set) var phase: AuthPhase?
  let signIn: SignInViewModel
  let home: HomeViewModel
  let addLink: AddLinkViewModel
  let shareIntents: ShareIntentCoordinator
  let nowPlaying: NowPlayingViewModel
  let settings: SettingsViewModel
  let search: SearchViewModel
  let notices: NoticesViewModel
  let playlist: PlaylistViewModel
  let browser: InAppBrowserModel
  let siteGated: SiteGatedCaptureCoordinator
  @Published var isNowPlayingPresented = false
  @Published var isSettingsPresented = false
  @Published var isSearchPresented = false
  @Published var isNoticesPresented = false
  @Published var isPlaylistPresented = false
  @Published var isAddLinkPresented = false
  private let authenticator: any AccountAuthenticating
  private var browserSubscription: AnyCancellable?

  init(authenticator: any AccountAuthenticating, epochMsProvider: @escaping @Sendable () -> Int64) {
    self.authenticator = authenticator
    let controller = StubPlaybackController()
    let queue = InMemoryPlaybackQueue(catalog: StubPostLibrary.defaultRecommended)
    home = HomeViewModel(
      library: StubPostLibrary(), queue: queue,
      playback: ControllerBackedPlayback(controller: controller), quota: StubPostPlayback())
    nowPlaying = NowPlayingViewModel(
      controller: controller, resumer: controller, epochMsProvider: epochMsProvider)
    playlist = PlaylistViewModel(queue: queue)
    search = SearchViewModel(library: StubPostLibrary())
    notices = NoticesViewModel(provider: StubNoticeProvider())
    let capturer = StubPostCapturer()
    let siteSessions = KeychainSiteSessionManager(keychain: SystemKeychainVault())
    settings = SettingsViewModel(account: authenticator, siteSessions: siteSessions)
    let browser = InAppBrowserModel(
      siteSessions: siteSessions, epochMsProvider: epochMsProvider,
      makeEngine: { WKBrowserEngine() })
    self.browser = browser
    let gated = SiteGatedCaptureCoordinator(capturer: capturer, queue: queue)
    siteGated = gated
    gated.observePlayback(
      isPlaying: nowPlaying.$display.map(\.isPlaying).eraseToAnyPublisher())
    gated.onNeedsSiteLogin = { domain in
      guard let url = URL(string: "https://\(domain)/") else { return }
      Task { await browser.open(.siteLogin(domain: domain, url: url)) }
    }
    browser.onSiteLoginStored = { domain in Task { await gated.siteLoginStored(domain: domain) } }
    browser.onSiteLoginAbandoned = { domain in gated.siteLoginAbandoned(domain: domain) }
    home.onViewOriginal = { card in
      guard let url = URL(string: "https://\(card.sourceDomain)/") else { return }
      Task { await browser.open(.originalPost(url)) }
    }
    let addLink = AddLinkViewModel(
      capturer: capturer, queue: queue, clipboard: SystemClipboard())
    self.addLink = addLink
    shareIntents = ShareIntentCoordinator(
      store: InMemoryPendingShareIntentStore(), epochMsProvider: epochMsProvider,
      process: { url in await addLink.submit(url: url, origin: .shareHandoff) })
    signIn = SignInViewModel(authenticator: authenticator, epochMsProvider: epochMsProvider)
    // The browser sheet is bound at the root, so root must redraw when the browser changes.
    browserSubscription = browser.objectWillChange.sink { [weak self] _ in
      self?.objectWillChange.send()
    }
  }

  func start() async {
    siteGated.start()
    await apply(await authenticator.currentPhase())
    for await next in authenticator.phaseUpdates() { await apply(next) }
  }
}

extension AppRootModel {
  fileprivate func apply(_ next: AuthPhase) async {
    phase = next
    FileSignInMarker(
      directory: FileManager.default.containerURL(
        forSecurityApplicationGroupIdentifier: "group.com.pcr.shared")
    ).write(isSignedIn: next.isSignedIn)
    await shareIntents.phaseDidChange(next)
  }
}

struct AppRootView: View {
  @StateObject var model: AppRootModel
  @Environment(\.scenePhase) private var scenePhase

  var body: some View {
    Group {
      switch model.phase {
      case .none:
        DSColor.background.ignoresSafeArea()
      case .some(let phase) where phase.isSignedIn:
        HomeView(
          model: model.home, onAdd: { model.isAddLinkPresented = true },
          onSettings: { model.isSettingsPresented = true },
          onSearch: { model.isSearchPresented = true },
          onNotices: { model.isNoticesPresented = true }
        )
        .sheet(
          isPresented: Binding(
            get: { model.browser.isOpen }, set: { if !$0 { Task { await model.browser.close() } } })
        ) {
          InAppBrowserView(model: model.browser)
        }
        .sheet(isPresented: $model.isSearchPresented) {
          SearchSheet(
            model: model.search, home: model.home, onClose: { model.isSearchPresented = false })
        }
        .sheet(isPresented: $model.isNoticesPresented) {
          NoticesSheet(model: model.notices, onClose: { model.isNoticesPresented = false })
        }
        .sheet(isPresented: $model.isSettingsPresented) {
          SettingsView(model: model.settings, onClose: { model.isSettingsPresented = false })
        }
        .safeAreaInset(edge: .bottom) { miniBar }
        .sheet(isPresented: $model.isNowPlayingPresented) {
          NowPlayingView(
            model: model.nowPlaying,
            postTitle: model.home.title(forPostId: model.nowPlaying.display.postId),
            onClose: { model.isNowPlayingPresented = false })
        }
        .sheet(isPresented: $model.isPlaylistPresented) {
          PlaylistView(model: model.playlist, onClose: { model.isPlaylistPresented = false })
        }
        .sheet(isPresented: $model.isAddLinkPresented) {
          AddLinkView(model: model.addLink, onClose: { model.isAddLinkPresented = false })
        }
      case .some:
        AuthFlowView(model: model.signIn)
      }
    }
    .task { await model.start() }
    .onChange(of: scenePhase) { newPhase in
      Task {
        if newPhase == .background { await model.browser.handleDidEnterBackground() }
        if newPhase != .inactive {
          await model.siteGated.foregroundScreenChanged(isActive: newPhase == .active)
        }
      }
    }
  }

  private var miniBar: some View {
    HStack(spacing: 12) {
      Button {
        model.isNowPlayingPresented = true
      } label: {
        Text(model.nowPlaying.display.statusText).dsText(.listRow).foregroundStyle(
          DSColor.foreground
        )
        .frame(maxWidth: .infinity, minHeight: DSButtonStyle.minHeightPt, alignment: .leading)
      }
      .accessibilityLabel(NowPlayingCopy.miniBarOpen)
      Button {
        model.isPlaylistPresented = true
      } label: {
        Image(systemName: "list.bullet").frame(width: 44, height: 44)
      }
      .accessibilityLabel(NowPlayingCopy.playlistTitle)
    }
    .foregroundStyle(DSColor.foreground)
    .padding(.horizontal, 20)
    .background(DSColor.card)
    .task {
      while !Task.isCancelled {
        await model.nowPlaying.refresh()
        try? await Task.sleep(nanoseconds: 1_000_000_000)
      }
    }
  }
}
