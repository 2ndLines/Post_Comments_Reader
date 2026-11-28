import Foundation
import SharedKit

/// Outcome produced when evaluating the remote/bundled signed client config bundle.
struct ClientConfigRefreshOutcome: Sendable, Equatable {
  let upgradePolicy: ClientUpgradePolicy
  let recommendedPromptVersion: String?
  let isServiceMaintenance: Bool
  let isCrossLangDisabled: Bool
  let appStoreURL: URL?

  static let normal = ClientConfigRefreshOutcome(
    upgradePolicy: .none,
    recommendedPromptVersion: nil,
    isServiceMaintenance: false,
    isCrossLangDisabled: false,
    appStoreURL: nil
  )
}

/// Bundled PRD v1.4 cross-cutting hooks injected into `AppRootModel` and Settings pages.
struct AppV14ServiceHooks {
  var refreshConfigBundle: (_ force: Bool) async -> ClientConfigRefreshOutcome
  var enforceForceUpgrade: () async -> Void
  var setShareDiagnosticsEnabled: @Sendable (Bool) async -> Void
  var flushDiagnosticsOnForeground: () async -> Void
  var isNetworkOnline: () async -> Bool
  var loadStoreProductPrices: () async -> [SubscriptionTier: String]
  var upgradeSubscription: (SubscriptionTier) async -> String?
  var restoreStorePurchases: (() async -> String)?
  var dataExportService: (any DataExportServicing)?
  var feedbackService: (any FeedbackSubmitting)?
  var complaintService: (any ComplianceComplaintServicing)?

  static var noop: AppV14ServiceHooks {
    AppV14ServiceHooks(
      refreshConfigBundle: { _ in .normal },
      enforceForceUpgrade: {},
      setShareDiagnosticsEnabled: { _ in },
      flushDiagnosticsOnForeground: {},
      isNetworkOnline: { true },
      loadStoreProductPrices: { [:] },
      upgradeSubscription: { _ in nil },
      restoreStorePurchases: nil,
      dataExportService: nil,
      feedbackService: nil,
      complaintService: nil
    )
  }
}

/// Dependencies required to construct production PRD v1.4 service hooks.
struct V14ProductionHooksDeps {
  let config: BffRuntimeConfig
  let transport: any StreamingHttpTransport
  let sessionStore: BffSessionStore
  let signer: RequestHmacSigner
  let playbackController: any PlaybackControlling
  let remoteRouter: RemoteCommandRouter
  let networkMonitor: any NetworkStatusMonitoring
  let diagnosticsStore: SanitizedDiagnosticsStore
  let epochMsProvider: @Sendable () -> Int64
}

extension AppServiceContainer {
  static func makeProductionV14Hooks(deps: V14ProductionHooksDeps) -> AppV14ServiceHooks {
    let clientVersion =
      (Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "2.6.0"
    let configManager = ClientConfigBundleManager(
      config: deps.config, transport: deps.transport, currentClientVersion: clientVersion,
      nowEpochMs: deps.epochMsProvider)
    let uploader = DiagnosticsBatchUploader(
      store: deps.diagnosticsStore, config: deps.config, transport: deps.transport,
      sessionStore: deps.sessionStore, epochMsProvider: deps.epochMsProvider)
    let storeKit = SystemStoreKitSubscriptionManager()
    let syncClient = BffSubscriptionSyncClient(
      config: deps.config, transport: deps.transport, sessionStore: deps.sessionStore,
      signer: deps.signer, epochMsProvider: deps.epochMsProvider)
    let exportService = BffDataExportService(
      config: deps.config, transport: deps.transport, sessionStore: deps.sessionStore,
      signer: deps.signer, epochMsProvider: deps.epochMsProvider)
    let feedbackAndComplaints = BffFeedbackAndComplaintsService(
      config: deps.config, transport: deps.transport, sessionStore: deps.sessionStore,
      signer: deps.signer, epochMsProvider: deps.epochMsProvider)

    return AppV14ServiceHooks(
      refreshConfigBundle: { force in
        await evaluateClientConfig(manager: configManager, force: force)
      },
      enforceForceUpgrade: {
        await ForceUpgradeEnforcer.activate(
          playbackController: deps.playbackController, remoteCommandRouter: deps.remoteRouter)
      },
      setShareDiagnosticsEnabled: { enabled in
        await deps.diagnosticsStore.setShareDiagnosticsEnabled(enabled)
      },
      flushDiagnosticsOnForeground: { _ = await uploader.flushNow() },
      isNetworkOnline: { await deps.networkMonitor.isConnected() },
      loadStoreProductPrices: { await storeKit.loadProductPrices() },
      upgradeSubscription: { tier in
        await performStoreKitUpgrade(tier: tier, storeKit: storeKit, syncClient: syncClient)
      },
      restoreStorePurchases: {
        await performStoreKitRestore(storeKit: storeKit, syncClient: syncClient)
      },
      dataExportService: exportService,
      feedbackService: feedbackAndComplaints,
      complaintService: feedbackAndComplaints
    )
  }

  private static func evaluateClientConfig(
    manager: ClientConfigBundleManager, force: Bool
  ) async -> ClientConfigRefreshOutcome {
    let evaluation = await manager.refreshIfDue(force: force)
    let recommendedVersion: String?
    if evaluation.shouldShowRecommendedPrompt {
      await manager.markRecommendedPromptShown(version: evaluation.recommendedVersion)
      recommendedVersion = evaluation.recommendedVersion
    } else {
      recommendedVersion = nil
    }
    return ClientConfigRefreshOutcome(
      upgradePolicy: evaluation.upgradePolicy,
      recommendedPromptVersion: recommendedVersion,
      isServiceMaintenance: evaluation.activeRuntimeFlags.serviceMaintenance,
      isCrossLangDisabled: evaluation.activeRuntimeFlags.crossLangDisabled,
      appStoreURL: ForceUpgradeOverlayView.fallbackAppStoreURL
    )
  }

  private static func performStoreKitUpgrade(
    tier: SubscriptionTier,
    storeKit: any StoreKitSubscriptionManaging,
    syncClient: BffSubscriptionSyncClient
  ) async -> String? {
    do {
      let signedTx = try await storeKit.purchase(tier: tier)
      let outcome = try await syncClient.syncTransaction(signedTx)
      return String(appLocalized: "已升级为 \(outcome.summary.tier.rawValue)。")
    } catch StoreKitPurchaseError.userCancelled {
      return nil
    } catch {
      return String(appLocalized: "订阅未完成，请稍后重试。")
    }
  }

  private static func performStoreKitRestore(
    storeKit: any StoreKitSubscriptionManaging,
    syncClient: BffSubscriptionSyncClient
  ) async -> String {
    do {
      let restored = try await storeKit.restorePurchases()
      for signedTx in restored {
        _ = try? await syncClient.syncTransaction(signedTx)
      }
      return restored.isEmpty
        ? String(appLocalized: "未发现可恢复的有效订阅。")
        : String(appLocalized: "已恢复购买并同步最新订阅状态。")
    } catch {
      return String(appLocalized: "恢复购买失败，请稍后重试。")
    }
  }
}
