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
  private let library: any PostLibraryProviding
  private let capturer: any PostCapturing
  private let onAppLaunch: () async -> Void
  private let onSignedInRefresh: () async -> Void
  private let fetchRemoteProfile: () async -> RemoteAccountProfileSnapshot?
  private let pushRemotePreferences: (String, Set<String>, DirectorPreferences) async -> Void
  private let applyEngineLanguagePreferences: (String, Set<String>) async -> Void
  private var libraryObservationTask: Task<Void, Never>?
  fileprivate var forwardChanges: [AnyCancellable] = []

  init(services: AppServiceContainer) {
    self.authenticator = services.authenticator
    self.library = services.library
    self.capturer = services.capturer
    self.onAppLaunch = services.onAppLaunch
    self.onSignedInRefresh = services.onSignedInRefresh
    self.fetchRemoteProfile = services.fetchRemoteProfile
    self.pushRemotePreferences = services.pushRemotePreferences
    self.applyEngineLanguagePreferences = services.applyEngineLanguagePreferences

    home = HomeViewModel(
      library: services.library, queue: services.queue, playback: services.playbackStarter,
      quota: services.quotaReserver, gate: services.quotaGate
    )
    nowPlaying = NowPlayingViewModel(
      controller: services.playbackController, resumer: services.playbackResumer,
      seeker: services.playbackSeeker, epochMsProvider: services.epochMsProvider
    )
    playlist = PlaylistViewModel(queue: services.queue)
    search = SearchViewModel(library: services.library)
    notices = NoticesViewModel(provider: services.notices)
    settings = SettingsViewModel(
      account: services.authenticator, siteSessions: services.siteSessions)
    let browserModel = InAppBrowserModel(
      siteSessions: services.siteSessions, epochMsProvider: services.epochMsProvider,
      makeEngine: services.makeBrowserEngine
    )
    self.browser = browserModel
    let gated = SiteGatedCaptureCoordinator(capturer: services.capturer, queue: services.queue)
    self.siteGated = gated
    let addLinkModel = AddLinkViewModel(
      capturer: services.capturer, queue: services.queue, clipboard: SystemClipboard())
    self.addLink = addLinkModel
    shareIntents = ShareIntentCoordinator(
      store: InMemoryPendingShareIntentStore(), epochMsProvider: services.epochMsProvider,
      process: { url in await addLinkModel.submit(url: url, origin: .shareHandoff) }
    )
    signIn = SignInViewModel(
      authenticator: services.authenticator, epochMsProvider: services.epochMsProvider)
    wireCallbacks(services: services, addLinkModel: addLinkModel)
    connect(gated: gated, browser: browserModel)
    wireRootObservation()
  }

  private func wireCallbacks(services: AppServiceContainer, addLinkModel: AddLinkViewModel) {
    nowPlaying.onToggleFavorite = { postId, isOn in
      try? await services.library.setFavorite(postId: postId, isFavorite: isOn)
    }
    nowPlaying.favoriteStatus = services.favoriteStatus
    nowPlaying.onPreferencesUpdated = { [weak self] directorPrefs in
      guard let self else { return }
      await self.pushRemotePreferences(
        self.settings.preferences.targetLanguageCode,
        self.settings.preferences.passthroughLanguageCodes,
        directorPrefs
      )
    }
    settings.onRefreshRemoteProfile = { [weak self] in
      await self?.syncRemoteProfileOnly()
    }
    settings.onPreferencesChanged = { [weak self] prefs in
      guard let self else { return }
      await self.applyEngineLanguagePreferences(
        prefs.targetLanguageCode, prefs.passthroughLanguageCodes)
      await self.nowPlaying.setRate(prefs.defaultRate)
      await self.nowPlaying.setLockScreenPrivacy(prefs.isLockScreenPrivacyEnabled)
      await self.pushRemotePreferences(
        prefs.targetLanguageCode, prefs.passthroughLanguageCodes, self.nowPlaying.preferences)
    }
    addLinkModel.onPlayNow = { postId in
      await services.playbackStarter.startPlayback(postId: postId)
    }
  }

  convenience init(
    authenticator: any AccountAuthenticating,
    epochMsProvider: @escaping @Sendable () -> Int64
  ) {
    self.init(
      services: AppServiceContainer.makeDevelopmentStub(
        authenticator: authenticator,
        epochMsProvider: epochMsProvider
      )
    )
  }

  deinit {
    libraryObservationTask?.cancel()
  }

  /// Opens the playing post's original page in the in-app browser.
  func openOriginalOfPlayingPost() {
    guard let postId = nowPlaying.display.postId else { return }
    Task { @MainActor [weak self] in
      guard let self, let card = await self.library.card(forPostId: postId) else { return }
      self.home.onViewOriginal(card)
    }
  }

  func start() async {
    await onAppLaunch()
    siteGated.start()
    observeLibraryUpdates()
    await apply(await authenticator.currentPhase())
    for await next in authenticator.phaseUpdates() { await apply(next) }
  }

  func handleDidBecomeActive() async {
    guard phase?.isSignedIn == true else { return }
    await syncRemoteAccountAndPosts()
    await home.load()
    await notices.refresh()
  }

  func syncRemoteProfileOnly() async {
    guard phase?.isSignedIn == true, let snapshot = await fetchRemoteProfile() else { return }
    phase = .signedIn(snapshot.summary)
    settings.applyRemoteProfile(
      summary: snapshot.summary,
      targetLanguageCode: snapshot.targetLanguageCode,
      passthroughLanguageCodes: snapshot.passthroughLanguageCodes
    )
    if let directorPrefs = snapshot.directorPreferences {
      nowPlaying.applyRemoteDirectorPreferences(directorPrefs)
    }
  }

  func syncRemoteAccountAndPosts() async {
    await syncRemoteProfileOnly()
    await onSignedInRefresh()
    await playlist.refresh()
  }

  func handleIncomingURL(_ url: URL) async {
    guard url.scheme?.lowercased() == "pcr" else { return }
    if url.host?.lowercased() == "share",
      let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
      let rawTarget = components.queryItems?.first(where: { $0.name == "url" })?.value,
      let sharedURL = URL(string: rawTarget)
    {
      await shareIntents.receive(url: sharedURL)
      return
    }
    if phase?.isSignedIn == true {
      _ = await capturer.ingestSharedInboxEnvelopes()
      await home.load()
    }
  }
}

extension AppRootModel {
  fileprivate func observeLibraryUpdates() {
    libraryObservationTask?.cancel()
    let updates = library.libraryUpdates()
    libraryObservationTask = Task { @MainActor [weak self] in
      for await _ in updates {
        guard let self else { return }
        await self.home.load()
        await self.playlist.refresh()
      }
    }
  }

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
      guard let url = card.sourceUrl ?? URL(string: "https://\(card.sourceDomain)/") else { return }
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
    if next.isSignedIn {
      await syncRemoteAccountAndPosts()
      await home.load()
    }
  }
}
