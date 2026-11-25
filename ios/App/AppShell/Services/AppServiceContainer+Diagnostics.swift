import Foundation
import IngestKit
import ShareExtensionCore
import SharedKit

struct ProductionStorageBundle {
  let baseDir: URL
  let keychain: any KeychainStoring
  let postStore: any EncryptedPostStoring
  let audioCache: EncryptedAudioCacheStore?
  let bookmarkStore: (any BookmarkPersisting)?
  let userStateStore: EncryptedLocalUserStateStore?
  let accounting: LocalStorageAccounting
}

@MainActor
struct ProductionDiagnosticsBundle {
  let store: SanitizedDiagnosticsStore
  let metricKit: MetricKitDiagnosticsBridge
  let crashTelemetry: RegionalCrashTelemetryAdapter
  let prober: AppConnectivityProber
}

struct DiagnosticsBundleDependencies {
  let config: BffRuntimeConfig
  let transport: any StreamingHttpTransport
  let sessionStore: BffSessionStore
  let networkMonitor: SystemNetworkStatusMonitor
  let storageDirectory: URL
  let epochMsProvider: @Sendable () -> Int64
}

extension AppServiceContainer {
  static func makeStorageBundle() -> ProductionStorageBundle {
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
    let userStateStore = try? EncryptedLocalUserStateStore(
      directory: baseDir.appendingPathComponent("user_state", isDirectory: true),
      keychain: keychain
    )
    let accounting = LocalStorageAccounting(
      baseDirectory: baseDir, audioCache: audioCache, postStore: postStore,
      userStateStore: userStateStore, bookmarkStore: bookmarkStore
    )
    return ProductionStorageBundle(
      baseDir: baseDir, keychain: keychain, postStore: postStore, audioCache: audioCache,
      bookmarkStore: bookmarkStore, userStateStore: userStateStore, accounting: accounting
    )
  }

  static func makeDiagnosticsBundle(_ deps: DiagnosticsBundleDependencies)
    -> ProductionDiagnosticsBundle
  {
    let store = SanitizedDiagnosticsStore(epochMsProvider: deps.epochMsProvider)
    let metricKit = MetricKitDiagnosticsBridge(store: store)
    let crashTelemetry = RegionalCrashTelemetryAdapter(initialRegion: deps.config.defaultRegion)
    let prober = AppConnectivityProber(
      config: deps.config,
      transport: deps.transport,
      sessionStore: deps.sessionStore,
      networkMonitor: deps.networkMonitor,
      storageDirectory: deps.storageDirectory,
      diagnostics: store,
      epochMsProvider: deps.epochMsProvider
    )
    return ProductionDiagnosticsBundle(
      store: store, metricKit: metricKit, crashTelemetry: crashTelemetry, prober: prober)
  }

  static func makeDefaultConnectivitySnapshot(region: RegionCode = .cnRegion)
    -> ConnectivityCheckSnapshot
  {
    ConnectivityCheckSnapshot(
      checkedAtEpochMs: systemEpochMs(),
      networkState: .healthy,
      networkSummary: String(appLocalized: "已连接网络"),
      serviceState: .healthy,
      serviceSummary: String(appLocalized: "服务连接正常"),
      serviceLatencyMs: 0,
      storageState: .healthy,
      storageSummary: String(appLocalized: "本机加密存储正常"),
      activeRegion: region,
      telemetryModeSummary: AppConnectivityProber.localizedTelemetrySummary(for: region)
    )
  }

  static func makePersistentPostStore(baseDir: URL, keychain: any KeychainStoring)
    -> any EncryptedPostStoring
  {
    let postDir = baseDir.appendingPathComponent("posts", isDirectory: true)
    if let diskStore = try? EncryptedPostStore(rootDirectory: postDir, keychain: keychain) {
      return diskStore
    }
    let fallbackDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_posts_fallback", isDirectory: true)
    if let tempStore = try? EncryptedPostStore(rootDirectory: fallbackDir, keychain: keychain) {
      return tempStore
    }
    return InMemoryFallbackPostStore()
  }

  static func resolveAppStorageDirectory() -> URL {
    let root =
      FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
      ?? FileManager.default.temporaryDirectory
    return root.appendingPathComponent("PostCommentsReader", isDirectory: true)
  }

  static func makeCaptureService(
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
