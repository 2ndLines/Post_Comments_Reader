import Foundation
import SharedKit

/// Composition root bundling all protocol-injected services for Main App and tests.
@MainActor
struct AppServiceContainer {
  let authenticator: any AccountAuthenticating
  let library: any PostLibraryProviding
  let queue: any PlaybackQueueManaging
  let playbackController: any PlaybackControlling
  let playbackResumer: any PlaybackResuming
  let playbackSeeker: (any PlaybackSeeking)?
  let playbackStarter: any PostPlaybackStarting
  let quotaReserver: any QuotaReserving
  let quotaGate: any QuotaGateServicing
  let capturer: any PostCapturing
  let notices: any AppNoticeProviding
  let siteSessions: any SiteSessionManaging
  let makeBrowserEngine: @MainActor () -> any BrowserEngine
  let epochMsProvider: @Sendable () -> Int64
  let favoriteStatus: (String) async -> Bool
  let onAppLaunch: () async -> Void
  let onSignedInRefresh: () async -> Void
  let fetchRemoteProfile: () async -> RemoteAccountProfileSnapshot?
  let pushRemotePreferences:
    (String, Set<String>, PerPostOverride, DirectorPreferences) async -> Void
  let applyEngineLanguagePreferences: (String, Set<String>, PerPostOverride) async -> Void
  let restartPlaybackWithPreferences: ((String, DirectorPreferences) async -> Void)?
  let measureStorageUsage: () async -> StorageUsageSnapshot
  let clearAudioCache: () async -> StorageUsageSnapshot
  let clearLocalData: () async -> StorageUsageSnapshot
  let applyTelemetryRegion: (RegionCode) async -> Void
  let runConnectivityCheck: () async -> ConnectivityCheckSnapshot
  let loadDiagnosticEvents: () async -> [SanitizedDiagnosticEvent]
  let exportDiagnosticSummary: (RegionCode, ConnectivityCheckSnapshot?) async -> String
  let clearDiagnosticEvents: () async -> Void
  let activateLocalUserState: () async -> ActivatedLocalUserState
  let deactivateLocalUserState: () async -> Void
  let persistLocalUserPreferences: (PersistedUserPreferences) async -> Void
  var v14: AppV14ServiceHooks = .noop

  static func makeDevelopmentStub(
    authenticator: any AccountAuthenticating,
    epochMsProvider: @escaping @Sendable () -> Int64,
    initialFavorites: [PostCardModel] = []
  ) -> AppServiceContainer {
    let controller = StubPlaybackController()
    let library = StubPostLibrary(favorites: initialFavorites)
    let queue = InMemoryPlaybackQueue(
      catalog: StubPostLibrary.catalog,
      initialPostIds: StubPostLibrary.defaultFavorites.map(\.postId)
    )
    let starter = ControllerBackedPlayback(controller: controller)
    let zeroStorage = StorageUsageSnapshot(audioCacheBytes: 0, totalLocalBytes: 0)
    return AppServiceContainer(
      authenticator: authenticator,
      library: library,
      queue: queue,
      playbackController: controller,
      playbackResumer: controller,
      playbackSeeker: controller,
      playbackStarter: starter,
      quotaReserver: StubPostPlayback(),
      quotaGate: PlaceholderQuotaServices(),
      capturer: StubPostCapturer(),
      notices: StubNoticeProvider(),
      siteSessions: KeychainSiteSessionManager(keychain: SystemKeychainVault()),
      makeBrowserEngine: { WKBrowserEngine() },
      epochMsProvider: epochMsProvider,
      favoriteStatus: { postId in await library.isFavorite(postId: postId) },
      onAppLaunch: {},
      onSignedInRefresh: {},
      fetchRemoteProfile: { nil },
      pushRemotePreferences: { _, _, _, _ in },
      applyEngineLanguagePreferences: { _, _, _ in },
      restartPlaybackWithPreferences: nil,
      measureStorageUsage: { zeroStorage },
      clearAudioCache: { zeroStorage },
      clearLocalData: { zeroStorage },
      applyTelemetryRegion: { _ in },
      runConnectivityCheck: { makeDefaultConnectivitySnapshot() },
      loadDiagnosticEvents: { [] },
      exportDiagnosticSummary: { region, _ in
        "PostCommentsReader Sanitized Diagnostics\nregion=\(region.rawValue)\nevents=none"
      },
      clearDiagnosticEvents: {},
      activateLocalUserState: { ActivatedLocalUserState(preferences: nil, currentPlayback: nil) },
      deactivateLocalUserState: {},
      persistLocalUserPreferences: { _ in }
    )
  }

  nonisolated static func systemEpochMs() -> Int64 {
    Int64(Date().timeIntervalSince1970 * 1_000)
  }

  #if DEBUG
    /// Deterministic local service graph used exclusively when launched with `--uitest`.
    static func makeUITestStub(arguments: [String]) -> AppServiceContainer {
      let skipOnboarding = arguments.contains("--uitest-skip-onboarding")
      OnboardingState.hasCompleted = skipOnboarding
      let isSignedIn = arguments.contains("--uitest-signed-in")
      let authenticator = DevelopmentAccountAuthenticator(initialSignedIn: isSignedIn)
      return makeDevelopmentStub(
        authenticator: authenticator,
        epochMsProvider: systemEpochMs,
        initialFavorites: StubPostLibrary.defaultFavorites
      )
    }
  #endif
}
