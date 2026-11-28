import Foundation
import IngestKit
import ShareExtensionCore
import SharedKit

private struct ProductionNetworkBundle {
  let config: BffRuntimeConfig
  let transport: any StreamingHttpTransport
  let sessionStore: BffSessionStore
  let signer: RequestHmacSigner
}

private struct ProductionPlaybackBundle {
  let engine: PlaybackEngine
  let networkMonitor: SystemNetworkStatusMonitor
  let remoteRouter: RemoteCommandRouter
}

private struct ProductionFeatureServices {
  let authenticator: BffAccountAuthenticator
  let library: BffPostLibrary
  let queue: PersistentPlaybackQueue
  let playback: ProductionPlaybackBundle
  let quota: BffQuotaGateService
  let capturer: PostCaptureService
  let notices: AppNoticeStore
  let profileSync: BffAccountProfileSync
  let inboxBootstrap: InboxKeyBootstrap
  let siteSessions: KeychainSiteSessionManager
  let freshInstallCleaner: FreshInstallKeychainCleaner
  let diagnostics: ProductionDiagnosticsBundle
  let sessionStore: BffSessionStore
}

extension AppServiceContainer {
  static func makeProduction(
    config: BffRuntimeConfig = .fromProcessEnvironment(),
    epochMsProvider: @escaping @Sendable () -> Int64 = Self.systemEpochMs
  ) -> AppServiceContainer {
    let storage = makeStorageBundle()
    let network = makeNetworkBundle(config: config, keychain: storage.keychain)
    let services = makeFeatureServices(
      storage: storage, network: network, epochMsProvider: epochMsProvider)
    let v14Hooks = makeProductionV14Hooks(
      deps: V14ProductionHooksDeps(
        config: network.config, transport: network.transport, sessionStore: network.sessionStore,
        signer: network.signer, playbackController: services.playback.engine,
        remoteRouter: services.playback.remoteRouter,
        networkMonitor: services.playback.networkMonitor,
        diagnosticsStore: services.diagnostics.store, epochMsProvider: epochMsProvider))
    return buildProductionContainer(
      storage: storage, services: services, v14Hooks: v14Hooks, epochMsProvider: epochMsProvider)
  }

  private static func makeFeatureServices(
    storage: ProductionStorageBundle, network: ProductionNetworkBundle,
    epochMsProvider: @escaping @Sendable () -> Int64
  ) -> ProductionFeatureServices {
    let library = BffPostLibrary(
      config: network.config, transport: network.transport, sessionStore: network.sessionStore,
      postStore: storage.postStore, epochMsProvider: epochMsProvider,
      localStateStore: storage.userStateStore)
    let queue = PersistentPlaybackQueue(
      library: library, localStateStore: storage.userStateStore, epochMsProvider: epochMsProvider)
    let notices = AppNoticeStore(
      epochMsProvider: epochMsProvider, localStateStore: storage.userStateStore)
    let playback = makePlaybackEngine(storage: storage, network: network, library: library)
    let diagnostics = makeDiagnosticsBundle(
      DiagnosticsBundleDependencies(
        config: network.config, transport: network.transport, sessionStore: network.sessionStore,
        networkMonitor: playback.networkMonitor, storageDirectory: storage.baseDir,
        epochMsProvider: epochMsProvider))
    let sharedContainer = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: "group.com.pcr.shared")
    let siteSessions = KeychainSiteSessionManager(keychain: storage.keychain)
    let eraseLocalState = makeLocalStateEraser(
      storage: storage, library: library, queue: queue, notices: notices,
      sharedContainer: sharedContainer)
    let auth = BffAccountAuthenticator(
      config: network.config, transport: network.transport, sessionStore: network.sessionStore,
      signer: network.signer, postStore: storage.postStore, epochMsProvider: epochMsProvider,
      networkMonitor: playback.networkMonitor, diagnostics: diagnostics.store,
      siteSessions: siteSessions, onEraseLocalState: eraseLocalState)
    let cleaner = FreshInstallKeychainCleaner(
      keychain: storage.keychain, sessionStore: network.sessionStore, siteSessions: siteSessions,
      postStore: storage.postStore, onEraseLocalStorage: eraseLocalState)
    return ProductionFeatureServices(
      authenticator: auth, library: library, queue: queue, playback: playback,
      quota: makeQuotaService(
        storage: storage, network: network, playback: playback, notices: notices),
      capturer: makeCaptureService(
        sharedContainer: sharedContainer, storage: storage, library: library, notices: notices),
      notices: notices,
      profileSync: BffAccountProfileSync(
        config: network.config, transport: network.transport, sessionStore: network.sessionStore,
        playbackEngine: playback.engine),
      inboxBootstrap: InboxKeyBootstrap(
        keychain: storage.keychain, sharedContainerDirectory: sharedContainer),
      siteSessions: siteSessions, freshInstallCleaner: cleaner, diagnostics: diagnostics,
      sessionStore: network.sessionStore)
  }

  private static func makeQuotaService(
    storage: ProductionStorageBundle, network: ProductionNetworkBundle,
    playback: ProductionPlaybackBundle, notices: AppNoticeStore
  ) -> BffQuotaGateService {
    BffQuotaGateService(
      config: network.config, transport: network.transport, sessionStore: network.sessionStore,
      playbackController: playback.engine, postStore: storage.postStore,
      audioCache: storage.audioCache,
      languagePrefsProvider: { await playback.engine.currentLanguagePreferences() },
      notices: notices)
  }

  private static func makeLocalStateEraser(
    storage: ProductionStorageBundle, library: BffPostLibrary, queue: PersistentPlaybackQueue,
    notices: AppNoticeStore, sharedContainer: URL?
  ) -> @Sendable () async -> Void {
    {
      _ = await storage.accounting.clearLocalData()
      await library.resetInMemoryState()
      await queue.resetInMemoryState()
      await notices.resetInMemoryState()
      FileSignInMarker(directory: sharedContainer).write(isSignedIn: false)
    }
  }

  private static func buildProductionContainer(
    storage: ProductionStorageBundle, services: ProductionFeatureServices,
    v14Hooks: AppV14ServiceHooks, epochMsProvider: @escaping @Sendable () -> Int64
  ) -> AppServiceContainer {
    let starter = ControllerBackedPlayback(controller: services.playback.engine)
    return AppServiceContainer(
      authenticator: services.authenticator, library: services.library, queue: services.queue,
      playbackController: services.playback.engine, playbackResumer: services.playback.engine,
      playbackSeeker: services.playback.engine, playbackStarter: starter,
      quotaReserver: services.quota, quotaGate: services.quota, capturer: services.capturer,
      notices: services.notices, siteSessions: services.siteSessions,
      makeBrowserEngine: { WKBrowserEngine() }, epochMsProvider: epochMsProvider,
      favoriteStatus: { await services.library.isFavorite(postId: $0) },
      onAppLaunch: {
        await performAppLaunch(storage: storage, services: services, starter: starter)
      },
      onSignedInRefresh: { await performSignedInRefresh(services: services) },
      fetchRemoteProfile: { await services.profileSync.fetchRemoteProfile() },
      pushRemotePreferences: {
        await services.profileSync.pushPreferences(
          targetLanguageCode: $0, passthroughLanguageCodes: $1, perPostOverride: $2,
          directorPreferences: $3)
      },
      applyEngineLanguagePreferences: {
        await services.profileSync.applyEngineLanguagePreferences(
          targetLanguageCode: $0, passthroughLanguageCodes: $1, perPostOverride: $2)
      },
      restartPlaybackWithPreferences: { await starter.startPlayback(postId: $0, preferences: $1) },
      measureStorageUsage: { await storage.accounting.measureUsage() },
      clearAudioCache: { await storage.accounting.clearAudioCache() },
      clearLocalData: { await storage.accounting.clearLocalData() },
      applyTelemetryRegion: {
        await services.diagnostics.crashTelemetry.applyRegionPolicy(region: $0)
      },
      runConnectivityCheck: { await services.diagnostics.prober.runCheck() },
      loadDiagnosticEvents: { await services.diagnostics.store.recentEvents(limit: 30) },
      exportDiagnosticSummary: {
        await services.diagnostics.store.exportSanitizedSummary(region: $0, check: $1)
      },
      clearDiagnosticEvents: { await services.diagnostics.store.clear() },
      activateLocalUserState: { await performActivateLocalUserState(storage, services) },
      deactivateLocalUserState: { await performDeactivateLocalUserState(storage, services) },
      persistLocalUserPreferences: { await storage.userStateStore?.saveUserPreferences($0) },
      v14: v14Hooks)
  }

  private static func performAppLaunch(
    storage: ProductionStorageBundle, services: ProductionFeatureServices,
    starter: ControllerBackedPlayback
  ) async {
    await storage.accounting.setOnDidClearLocalData {
      await services.library.resetInMemoryState()
      await services.queue.resetInMemoryState()
      await services.notices.resetInMemoryState()
    }
    _ = await services.freshInstallCleaner.cleanIfFreshInstall()
    await services.playback.networkMonitor.startMonitoring()
    services.diagnostics.metricKit.start()
    await services.playback.remoteRouter.setRestartHandler { postId in
      await starter.startPlayback(postId: postId)
    }
    services.playback.remoteRouter.bindSystemRemoteCommandCenter()
    await services.inboxBootstrap.ensurePublicKeyExported()
  }

  private static func performActivateLocalUserState(
    _ storage: ProductionStorageBundle, _ services: ProductionFeatureServices
  ) async -> ActivatedLocalUserState {
    await storage.userStateStore?.activateAccount(
      accountId: await services.sessionStore.currentAccountId())
    await services.library.reloadForActiveAccount()
    await services.queue.reloadForActiveAccount()
    await services.notices.reloadForActiveAccount()
    return ActivatedLocalUserState(
      preferences: await storage.userStateStore?.loadUserPreferences(),
      currentPlayback: await storage.userStateStore?.loadCurrentPlayback())
  }

  private static func performDeactivateLocalUserState(
    _ storage: ProductionStorageBundle, _ services: ProductionFeatureServices
  ) async {
    await storage.userStateStore?.deactivateAccount()
    await services.library.resetInMemoryState()
    await services.queue.resetInMemoryState()
    await services.notices.resetInMemoryState()
  }
  private static func performSignedInRefresh(services: ProductionFeatureServices) async {
    await services.library.refreshRecommendedFeed()
    let accountPosts = await services.library.refreshAccountPosts()
    await services.queue.syncAccountPosts(accountPosts)
    _ = await services.capturer.ingestSharedInboxEnvelopes()
  }
  private static func makeNetworkBundle(
    config: BffRuntimeConfig, keychain: any KeychainStoring
  ) -> ProductionNetworkBundle {
    let sessionStore = BffSessionStore(keychain: keychain, defaultRegion: config.defaultRegion)
    let transport = config.makeStreamingTransport(for: config.defaultRegion)
    let signer = RequestHmacSigner(
      signingKeyProvider: sessionStore, accessTokenProvider: sessionStore)
    return ProductionNetworkBundle(
      config: config, transport: transport, sessionStore: sessionStore, signer: signer)
  }

  private static func makePlaybackEngine(
    storage: ProductionStorageBundle, network: ProductionNetworkBundle, library: BffPostLibrary
  ) -> ProductionPlaybackBundle {
    let router = network.config.makeRouter(for: network.config.defaultRegion)
    let sseClient = SseStreamingOrchestrationClient(
      router: router, signer: network.signer, transport: network.transport,
      postStore: storage.postStore, regionProvider: { await network.sessionStore.currentRegion() })
    let integrityGate = IntegrityAssertionGate(
      postStore: storage.postStore, audioCache: storage.audioCache)
    let audioTransport = network.config.makeAudioDataTransport(
      for: network.config.defaultRegion, accessTokenProvider: network.sessionStore)
    let mixer = AudioMixerPipeline(
      renderBackend: AVAudioEngineRenderBackend(), audioTransport: audioTransport)
    let localReading = LocalReadingCoordinator(
      postStore: storage.postStore, integrityGate: integrityGate,
      speechSynthesizer: SystemLocalSpeechSynthesizer(), textTranslator: SystemLocalTextTranslator()
    )
    let networkMonitor = SystemNetworkStatusMonitor()
    let engine = PlaybackEngine(
      postStore: storage.postStore, sseClient: sseClient, integrityGate: integrityGate,
      audioCache: storage.audioCache, mixer: mixer, localReading: localReading,
      privacyGuard: LockScreenPrivacyGuard(), bookmarkStore: storage.bookmarkStore,
      positionStore: storage.userStateStore, networkMonitor: networkMonitor,
      remotePostLoader: { try await library.loadOrFetchCanonicalPost(postId: $0) })
    return ProductionPlaybackBundle(
      engine: engine, networkMonitor: networkMonitor,
      remoteRouter: RemoteCommandRouter(engine: engine))
  }
}
