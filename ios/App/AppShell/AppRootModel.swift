import ShareExtensionCore
import SharedKit
import SwiftUI

/// Follows the authentication phase: signed out stays in the sign-in flow, signed in shows the main interface.
@MainActor
@Observable
public final class AppRootModel {
  private(set) var phase: AuthPhase?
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
  var sheet: RootSheet?
  var cover: RootCover?
  var pendingSettingsSection: SettingsSection?
  var activeNoticeDestination: NoticeDestination?
  var isForceUpgradeRequired = false
  var forceUpgradeAppStoreURL: URL?
  var recommendedUpgradeVersion: String?
  var homeServiceStatus = HomeServiceStatus()
  let v14: AppV14ServiceHooks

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
  @ObservationIgnored var libraryObservationTask: Task<Void, Never>?
  @ObservationIgnored var observationLoops: [ObservationLoop] = []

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
    self.v14 = services.v14

    home = HomeViewModel(
      library: services.library, queue: services.queue, playback: services.playbackStarter,
      quota: services.quotaReserver, gate: services.quotaGate)
    nowPlaying = NowPlayingViewModel(
      controller: services.playbackController, resumer: services.playbackResumer,
      seeker: services.playbackSeeker, epochMsProvider: services.epochMsProvider)
    playlist = PlaylistViewModel(queue: services.queue)
    search = SearchViewModel(library: services.library)
    notices = NoticesViewModel(provider: services.notices)
    settings = SettingsViewModel(
      account: services.authenticator, siteSessions: services.siteSessions)
    browser = InAppBrowserModel(
      siteSessions: services.siteSessions, epochMsProvider: services.epochMsProvider,
      makeEngine: services.makeBrowserEngine)
    siteGated = SiteGatedCaptureCoordinator(capturer: services.capturer, queue: services.queue)
    let addLinkModel = AddLinkViewModel(
      capturer: services.capturer, queue: services.queue, clipboard: SystemClipboard())
    self.addLink = addLinkModel
    shareIntents = ShareIntentCoordinator(
      store: AppGroupPendingShareIntentStore(), epochMsProvider: services.epochMsProvider,
      process: { url in await addLinkModel.submit(url: url, origin: .shareHandoff) })
    signIn = SignInViewModel(
      authenticator: services.authenticator, epochMsProvider: services.epochMsProvider)
    wireAll(services: services)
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

  public static func makeDefault(processArguments: [String]) -> AppRootModel {
    let services: AppServiceContainer
    #if DEBUG
      if processArguments.contains("--uitest") {
        services = AppServiceContainer.makeUITestStub(arguments: processArguments)
      } else {
        services = AppServiceContainer.makeProduction()
      }
    #else
      services = AppServiceContainer.makeProduction()
    #endif
    return AppRootModel(services: services)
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
    await refreshV14RuntimeState(forceConfig: true)
    siteGated.start()
    observeLibraryUpdates()
    await apply(await authenticator.currentPhase())
    for await next in authenticator.phaseUpdates() { await apply(next) }
  }

  func handleDidBecomeActive() async {
    await refreshV14RuntimeState(forceConfig: false)
    guard phase?.isSignedIn == true else { return }
    await home.handleDidReturnToForeground()
    await v14.flushDiagnosticsOnForeground()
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
      passthroughLanguageCodes: snapshot.passthroughLanguageCodes,
      remainingQuotaPct: snapshot.remainingQuotaPct,
      quotaResetAtEpochMs: snapshot.quotaResetAtEpochMs,
      quotaReferenceRates: snapshot.quotaReferenceRates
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
}
