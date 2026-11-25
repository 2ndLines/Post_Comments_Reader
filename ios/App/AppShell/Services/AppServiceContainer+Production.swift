import Foundation
import IngestKit
import ShareExtensionCore
import SharedKit

private struct ProductionStorageBundle {
  let baseDir: URL
  let keychain: any KeychainStoring
  let postStore: any EncryptedPostStoring
  let audioCache: EncryptedAudioCacheStore?
  let bookmarkStore: (any BookmarkPersisting)?
  let accounting: LocalStorageAccounting
}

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
  let diagnostics: ProductionDiagnosticsBundle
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
    return buildProductionContainer(
      storage: storage, services: services, epochMsProvider: epochMsProvider)
  }

  private static func makeFeatureServices(
    storage: ProductionStorageBundle,
    network: ProductionNetworkBundle,
    epochMsProvider: @escaping @Sendable () -> Int64
  ) -> ProductionFeatureServices {
    let library = BffPostLibrary(
      config: network.config, transport: network.transport, sessionStore: network.sessionStore,
      postStore: storage.postStore, epochMsProvider: epochMsProvider)
    let notices = AppNoticeStore(epochMsProvider: epochMsProvider)
    let playback = makePlaybackEngine(storage: storage, network: network, library: library)
    let diagnostics = makeDiagnosticsBundle(
      DiagnosticsBundleDependencies(
        config: network.config, transport: network.transport, sessionStore: network.sessionStore,
        networkMonitor: playback.networkMonitor, storageDirectory: storage.baseDir,
        epochMsProvider: epochMsProvider))
    let sharedContainer = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: "group.com.pcr.shared")
    return ProductionFeatureServices(
      authenticator: BffAccountAuthenticator(
        config: network.config, transport: network.transport, sessionStore: network.sessionStore,
        signer: network.signer, postStore: storage.postStore, epochMsProvider: epochMsProvider,
        networkMonitor: playback.networkMonitor, diagnostics: diagnostics.store),
      library: library,
      queue: PersistentPlaybackQueue(library: library),
      playback: playback,
      quota: BffQuotaGateService(
        config: network.config, transport: network.transport, sessionStore: network.sessionStore,
        playbackController: playback.engine, postStore: storage.postStore,
        audioCache: storage.audioCache,
        languagePrefsProvider: { await playback.engine.currentLanguagePreferences() },
        notices: notices),
      capturer: makeCaptureService(
        sharedContainer: sharedContainer, storage: storage, library: library, notices: notices),
      notices: notices,
      profileSync: BffAccountProfileSync(
        config: network.config, transport: network.transport, sessionStore: network.sessionStore,
        playbackEngine: playback.engine),
      inboxBootstrap: InboxKeyBootstrap(
        keychain: storage.keychain, sharedContainerDirectory: sharedContainer),
      diagnostics: diagnostics
    )
  }

  private static func buildProductionContainer(
    storage: ProductionStorageBundle,
    services: ProductionFeatureServices,
    epochMsProvider: @escaping @Sendable () -> Int64
  ) -> AppServiceContainer {
    let starter = ControllerBackedPlayback(controller: services.playback.engine)
    return AppServiceContainer(
      authenticator: services.authenticator, library: services.library, queue: services.queue,
      playbackController: services.playback.engine, playbackResumer: services.playback.engine,
      playbackSeeker: services.playback.engine,
      playbackStarter: starter,
      quotaReserver: services.quota, quotaGate: services.quota, capturer: services.capturer,
      notices: services.notices,
      siteSessions: KeychainSiteSessionManager(keychain: storage.keychain),
      makeBrowserEngine: { WKBrowserEngine() }, epochMsProvider: epochMsProvider,
      favoriteStatus: { postId in await services.library.isFavorite(postId: postId) },
      onAppLaunch: { await performAppLaunch(services: services, starter: starter) },
      onSignedInRefresh: { await performSignedInRefresh(services: services) },
      fetchRemoteProfile: { await services.profileSync.fetchRemoteProfile() },
      pushRemotePreferences: { targetLang, passthrough, overrideMode, director in
        await services.profileSync.pushPreferences(
          targetLanguageCode: targetLang, passthroughLanguageCodes: passthrough,
          perPostOverride: overrideMode, directorPreferences: director)
      },
      applyEngineLanguagePreferences: { targetLang, passthrough, overrideMode in
        await services.profileSync.applyEngineLanguagePreferences(
          targetLanguageCode: targetLang, passthroughLanguageCodes: passthrough,
          perPostOverride: overrideMode)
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
      clearDiagnosticEvents: { await services.diagnostics.store.clear() }
    )
  }

  private static func performAppLaunch(
    services: ProductionFeatureServices, starter: ControllerBackedPlayback
  ) async {
    await services.playback.networkMonitor.startMonitoring()
    services.diagnostics.metricKit.start()
    await services.playback.remoteRouter.setRestartHandler {
      await starter.startPlayback(postId: $0)
    }
    services.playback.remoteRouter.bindSystemRemoteCommandCenter()
    await services.inboxBootstrap.ensurePublicKeyExported()
  }

  private static func performSignedInRefresh(services: ProductionFeatureServices) async {
    await services.library.refreshRecommendedFeed()
    let accountPosts = await services.library.refreshAccountPosts()
    await services.queue.syncAccountPosts(accountPosts)
    _ = await services.capturer.ingestSharedInboxEnvelopes()
  }

  private static func makeStorageBundle() -> ProductionStorageBundle {
    #if targetEnvironment(simulator)
      let keychain: any KeychainStoring = SimulatorResilientKeychainVault()
    #else
      let keychain: any KeychainStoring = SystemKeychainVault()
    #endif
    let baseDir = resolveAppStorageDirectory()
    let postStore = makePersistentPostStore(baseDir: baseDir, keychain: keychain)
    let audioCache = try? EncryptedAudioCacheStore(
      cacheDirectory: baseDir.appendingPathComponent("audio_cache", isDirectory: true),
      keychain: keychain,
      postStore: postStore
    )
    let bookmarkStore = try? FileEncryptedBookmarkStore(
      directory: baseDir.appendingPathComponent("bookmarks", isDirectory: true),
      keychain: keychain
    )
    let accounting = LocalStorageAccounting(
      baseDirectory: baseDir, audioCache: audioCache, postStore: postStore)
    return ProductionStorageBundle(
      baseDir: baseDir, keychain: keychain, postStore: postStore, audioCache: audioCache,
      bookmarkStore: bookmarkStore, accounting: accounting
    )
  }

  private static func makeNetworkBundle(config: BffRuntimeConfig, keychain: any KeychainStoring)
    -> ProductionNetworkBundle
  {
    let sessionStore = BffSessionStore(keychain: keychain, defaultRegion: config.defaultRegion)
    let transport = config.makeStreamingTransport(for: config.defaultRegion)
    let signer = RequestHmacSigner(
      signingKeyProvider: sessionStore, accessTokenProvider: sessionStore)
    return ProductionNetworkBundle(
      config: config, transport: transport, sessionStore: sessionStore, signer: signer)
  }

  private static func makePlaybackEngine(
    storage: ProductionStorageBundle,
    network: ProductionNetworkBundle,
    library: BffPostLibrary
  ) -> ProductionPlaybackBundle {
    let router = network.config.makeRouter(for: network.config.defaultRegion)
    let sseClient = SseStreamingOrchestrationClient(
      router: router, signer: network.signer, transport: network.transport,
      postStore: storage.postStore,
      regionProvider: { await network.sessionStore.currentRegion() }
    )
    let integrityGate = IntegrityAssertionGate(
      postStore: storage.postStore, audioCache: storage.audioCache)
    let audioTransport = network.config.makeAudioDataTransport(
      for: network.config.defaultRegion, accessTokenProvider: network.sessionStore)
    let mixer = AudioMixerPipeline(
      renderBackend: AVAudioEngineRenderBackend(), audioTransport: audioTransport)
    let localReading = LocalReadingCoordinator(
      postStore: storage.postStore, integrityGate: integrityGate,
      speechSynthesizer: SystemLocalSpeechSynthesizer(),
      textTranslator: SystemLocalTextTranslator()
    )
    let networkMonitor = SystemNetworkStatusMonitor()
    let engine = PlaybackEngine(
      postStore: storage.postStore, sseClient: sseClient, integrityGate: integrityGate,
      audioCache: storage.audioCache, mixer: mixer, localReading: localReading,
      privacyGuard: LockScreenPrivacyGuard(), bookmarkStore: storage.bookmarkStore,
      networkMonitor: networkMonitor,
      remotePostLoader: { postId in try await library.loadOrFetchCanonicalPost(postId: postId) }
    )
    let remoteRouter = RemoteCommandRouter(engine: engine)
    return ProductionPlaybackBundle(
      engine: engine, networkMonitor: networkMonitor, remoteRouter: remoteRouter)
  }

  private static func makeCaptureService(
    sharedContainer: URL?,
    storage: ProductionStorageBundle,
    library: BffPostLibrary,
    notices: AppNoticeStore
  ) -> PostCaptureService {
    let webKitExtractor = OnDemandWebKitExtractor(keychain: storage.keychain)
    let inboxConsumer = sharedContainer.map { container in
      InboxConsumerCoordinator(
        inboxDirectory: container.appendingPathComponent("Inbox", isDirectory: true),
        keychain: storage.keychain, postStore: storage.postStore, webKitExtractor: webKitExtractor
      )
    }
    return PostCaptureService(
      webKitExtractor: webKitExtractor, inboxConsumer: inboxConsumer,
      postStore: storage.postStore, keychain: storage.keychain,
      onPostPersisted: { post, title in
        await library.registerCapturedPost(post, title: title)
        await notices.record(kind: .postReady, relatedDomain: post.sourceDomain)
      }
    )
  }
}
