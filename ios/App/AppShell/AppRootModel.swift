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
  /// The single modal shown over the main interface.
  @Published var sheet: RootSheet?
  @Published var cover: RootCover?
  private let authenticator: any AccountAuthenticating
  fileprivate var forwardChanges: [AnyCancellable] = []

  init(authenticator: any AccountAuthenticating, epochMsProvider: @escaping @Sendable () -> Int64) {
    self.authenticator = authenticator
    let controller = StubPlaybackController()
    let queue = InMemoryPlaybackQueue(
      catalog: StubPostLibrary.catalog,
      initialPostIds: StubPostLibrary.defaultFavorites.map(\.postId))
    let library = StubPostLibrary()
    let playbackStarter = ControllerBackedPlayback(controller: controller)
    home = HomeViewModel(
      library: library, queue: queue,
      playback: ControllerBackedPlayback(controller: controller), quota: StubPostPlayback())
    nowPlaying = NowPlayingViewModel(
      controller: controller, resumer: controller, seeker: controller,
      epochMsProvider: epochMsProvider)
    nowPlaying.onToggleFavorite = { postId, isOn in
      try? await library.setFavorite(postId: postId, isFavorite: isOn)
    }
    nowPlaying.favoriteStatus = { postId in await library.isFavorite(postId: postId) }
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
    let addLink = AddLinkViewModel(
      capturer: capturer, queue: queue, clipboard: SystemClipboard())
    self.addLink = addLink
    addLink.onPlayNow = { postId in await playbackStarter.startPlayback(postId: postId) }
    shareIntents = ShareIntentCoordinator(
      store: InMemoryPendingShareIntentStore(), epochMsProvider: epochMsProvider,
      process: { url in await addLink.submit(url: url, origin: .shareHandoff) })
    signIn = SignInViewModel(authenticator: authenticator, epochMsProvider: epochMsProvider)
    connect(gated: gated, browser: browser)
    wireRootObservation()
  }

  /// Opens the playing post's original page in the in-app browser.
  func openOriginalOfPlayingPost() {
    let postId = nowPlaying.display.postId
    guard let card = StubPostLibrary.catalog.first(where: { $0.postId == postId }) else { return }
    home.onViewOriginal(card)
  }

  func start() async {
    siteGated.start()
    await apply(await authenticator.currentPhase())
    for await next in authenticator.phaseUpdates() { await apply(next) }
  }
}

extension AppRootModel {
  /// Site-gated capture, the in-app browser and original-post links talk to each other here.
  fileprivate func connect(gated: SiteGatedCaptureCoordinator, browser: InAppBrowserModel) {
    gated.observePlayback(isPlaying: nowPlaying.$display.map(\.isPlaying).eraseToAnyPublisher())
    gated.onNeedsSiteLogin = { domain in
      guard let url = URL(string: "https://\(domain)/") else { return }
      Task { await browser.open(.siteLogin(domain: domain, url: url)) }
    }
    browser.onSiteLoginStored = { domain in Task { await gated.siteLoginStored(domain: domain) } }
    browser.onSiteLoginAbandoned = { domain in gated.siteLoginAbandoned(domain: domain) }
    settings.onOpenDocument = { document in
      guard let url = document.url else { return }
      Task { await browser.open(.help(url)) }
    }
    home.onOpenPlayer = { [weak self] in self?.sheet = .nowPlaying }
    home.onViewOriginal = { card in
      guard let url = URL(string: "https://\(card.sourceDomain)/") else { return }
      Task { await browser.open(.originalPost(url)) }
    }
  }

  fileprivate func wireRootObservation() {
    notices.$notices.map { $0.contains { !$0.isRead } }.assign(to: &home.$hasUnreadNotices)
    // Root-level UI reads these models (sheets, mini player), so root must redraw when they change.
    forwardChanges = [
      browser.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() },
      // Root reads only whether something is loaded and which post; per-tick changes stay inside the player.
      nowPlaying.$display.map(\.postId).removeDuplicates().dropFirst().sink { [weak self] _ in
        self?.objectWillChange.send()
      },
      settings.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() },
      home.objectWillChange.sink { [weak self] _ in self?.objectWillChange.send() },
    ]
  }
}

extension AppRootModel {
  fileprivate func apply(_ next: AuthPhase) async {
    phase = next
    if !next.isSignedIn {
      // Whatever was open belongs to the account that just left; the next sign-in starts clean.
      sheet = nil
      cover = nil
    }
    FileSignInMarker(
      directory: FileManager.default.containerURL(
        forSecurityApplicationGroupIdentifier: "group.com.pcr.shared")
    ).write(isSignedIn: next.isSignedIn)
    await shareIntents.phaseDidChange(next)
  }
}
