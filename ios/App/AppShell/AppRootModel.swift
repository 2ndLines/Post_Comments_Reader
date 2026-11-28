import Combine
import ShareExtensionCore
import SharedKit
import SwiftUI

/// Follows the authentication phase: signed out stays in the sign-in flow, signed in shows the main interface.
@MainActor
final class AppRootModel: ObservableObject {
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
  @Published var sheet: RootSheet?
  @Published var cover: RootCover?
  @Published var pendingSettingsSection: SettingsSection?
  @Published private(set) var activeNoticeDestination: NoticeDestination?

  let authenticator: any AccountAuthenticating
  let library: any PostLibraryProviding
  let capturer: any PostCapturing
  let playbackStarter: any PostPlaybackStarting
  let onAppLaunch: () async -> Void
  let onSignedInRefresh: () async -> Void
  let fetchRemoteProfile: () async -> RemoteAccountProfileSnapshot?
  let pushRemotePreferences:
    (String, Set<String>, PerPostOverride, DirectorPreferences) async -> Void
  let applyEngineLanguagePreferences: (String, Set<String>, PerPostOverride) async -> Void
  let applyTelemetryRegion: (RegionCode) async -> Void
  let activateLocalUserState: () async -> ActivatedLocalUserState
  let deactivateLocalUserState: () async -> Void
  let persistLocalUserPreferences: (PersistedUserPreferences) async -> Void
  var libraryObservationTask: Task<Void, Never>?
  var forwardChanges: [AnyCancellable] = []

  init(services: AppServiceContainer) {
    self.authenticator = services.authenticator
    self.library = services.library
    self.capturer = services.capturer
    self.playbackStarter = services.playbackStarter
    self.onAppLaunch = services.onAppLaunch
    self.onSignedInRefresh = services.onSignedInRefresh
    self.fetchRemoteProfile = services.fetchRemoteProfile
    self.pushRemotePreferences = services.pushRemotePreferences
    self.applyEngineLanguagePreferences = services.applyEngineLanguagePreferences
    self.applyTelemetryRegion = services.applyTelemetryRegion
    self.activateLocalUserState = services.activateLocalUserState
    self.deactivateLocalUserState = services.deactivateLocalUserState
    self.persistLocalUserPreferences = services.persistLocalUserPreferences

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
      store: AppGroupPendingShareIntentStore(), epochMsProvider: services.epochMsProvider,
      process: { url in await addLinkModel.submit(url: url, origin: .shareHandoff) }
    )
    signIn = SignInViewModel(
      authenticator: services.authenticator, epochMsProvider: services.epochMsProvider)
    wireCallbacks(services: services, addLinkModel: addLinkModel)
    connect(gated: gated, browser: browserModel)
    wireRootObservation()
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

  func postTitle(forPostId postId: String?) -> String {
    let fromHome = home.title(forPostId: postId)
    if !fromHome.isEmpty { return fromHome }
    return playlist.items.first { $0.postId == postId }?.title ?? ""
  }

  func postBody(forPostId postId: String?) -> String {
    let fromHome = home.excerpt(forPostId: postId)
    if !fromHome.isEmpty { return fromHome }
    return playlist.items.first { $0.postId == postId }?.excerpt ?? ""
  }

  func postSourceDomain(forPostId postId: String?) -> String {
    if let card = playlist.items.first(where: { $0.postId == postId }) {
      return card.sourceDomain
    }
    if let card = home.posts.first(where: { $0.postId == postId }) {
      return card.sourceDomain
    }
    return ""
  }

  func setPhase(_ next: AuthPhase) { phase = next }

  func syncRemoteProfileOnly() async {
    guard phase?.isSignedIn == true, let snapshot = await fetchRemoteProfile() else { return }
    phase = .signedIn(snapshot.summary)
    nowPlaying.updateSubscriptionTier(snapshot.summary.tier)
    settings.applyRemoteProfile(
      summary: snapshot.summary,
      remainingMc: snapshot.remainingMc,
      targetLanguageCode: snapshot.targetLanguageCode,
      passthroughLanguageCodes: snapshot.passthroughLanguageCodes
    )
    if let overrideMode = snapshot.perPostOverride {
      nowPlaying.applyRemoteReadingMode(Self.toReadingMode(overrideMode))
    }
    if let directorPrefs = snapshot.directorPreferences {
      nowPlaying.applyRemoteDirectorPreferences(directorPrefs)
      if let starter = playbackStarter as? ControllerBackedPlayback {
        await starter.updatePreferences(directorPrefs)
      }
    }
  }

  func syncRemoteAccountAndPosts() async {
    await syncRemoteProfileOnly()
    await onSignedInRefresh()
    await playlist.refresh()
    syncSharedQueuedURLIndex(clearInbox: true)
  }

  func handleNoticeTap(_ notice: AppNotice) async {
    let matchedPostId = notice.kind == .postReady ? await resolvePostId(for: notice) : nil
    let destination = NoticesViewModel.destination(for: notice, matchedPostId: matchedPostId)
    await navigate(to: destination)
  }

  func navigate(to destination: NoticeDestination) async {
    activeNoticeDestination = destination
    sheet = nil
    switch destination {
    case .post(let postId):
      if let card = await library.card(forPostId: postId) {
        await home.playNow(card)
      } else if !postId.isEmpty {
        await playbackStarter.startPlayback(postId: postId)
        sheet = .nowPlaying
      }
    case .siteLogin(let domain):
      if !domain.isEmpty, let url = URL(string: "https://\(domain)/") {
        await browser.open(.siteLogin(domain: domain, url: url))
      } else {
        pendingSettingsSection = .security
        cover = .settings
      }
    case .subscription:
      openSettingsSection(.subscription)
    case .complaints:
      openSettingsSection(.help)
    case .dataExport:
      openSettingsSection(.account)
    }
  }

  private func openSettingsSection(_ section: SettingsSection) {
    pendingSettingsSection = section
    cover = .settings
  }

  func handleDidEnterBackground() async {
    if phase?.isSignedIn != true, !signIn.isCountingDown, !signIn.isBusy {
      await abandonSignIn()
    }
  }

  func abandonSignIn() async { await shareIntents.signInAbandoned() }

  private func resolvePostId(for notice: AppNotice) async -> String? {
    let candidates = home.posts + playlist.items
    if let domain = notice.relatedDomain, !domain.isEmpty {
      if let byId = candidates.first(where: { $0.postId == domain }) { return byId.postId }
      if let directCard = await library.card(forPostId: domain) { return directCard.postId }
      if let byDomain = candidates.first(where: { $0.sourceDomain == domain }) {
        return byDomain.postId
      }
      let all = await library.posts(in: .recommended) + library.posts(in: .favorites)
      if let fromLib = all.first(where: { $0.sourceDomain == domain }) { return fromLib.postId }
    }
    return candidates.first(where: { !$0.isSample })?.postId ?? candidates.first?.postId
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
