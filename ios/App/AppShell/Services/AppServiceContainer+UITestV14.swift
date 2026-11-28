#if DEBUG
  import Foundation
  import SharedKit

  private actor UITestFeedbackAndComplaintsStub: FeedbackSubmitting, ComplianceComplaintServicing {
    private var complaints: [ClientComplaintRecord] = []

    func submitFeedback(
      content: String, appVersion: String, osVersion: String, recentTaskIds: [String]
    ) async throws(FeedbackServiceError) -> FeedbackSubmitResult {
      let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
      guard !trimmed.isEmpty, trimmed.count <= 500 else { throw .invalidPayload }
      return FeedbackSubmitResult(
        feedbackId: "fb_uitest_001",
        submittedAtEpochMs: AppServiceContainer.systemEpochMs()
      )
    }

    func submitComplaint(
      category: ComplianceComplaintCategory, taskId: String?, description: String?
    ) async throws(ComplaintServiceError) -> ClientComplaintRecord {
      let nowMs = AppServiceContainer.systemEpochMs()
      let record = ClientComplaintRecord(
        complaintId: "cmp_uitest_\(complaints.count + 1)",
        category: category,
        taskId: taskId,
        status: .received,
        resolutionSummary: nil,
        submittedAtEpochMs: nowMs,
        updatedAtEpochMs: nowMs
      )
      complaints.insert(record, at: 0)
      return record
    }

    func listComplaints() async throws(ComplaintServiceError) -> [ClientComplaintRecord] {
      complaints
    }
  }

  private actor UITestDataExportStub: DataExportServicing {
    private var latestRecord: DataExportRecord?

    func requestExport() async throws(DataExportFailure) -> DataExportRecord {
      let nowMs = AppServiceContainer.systemEpochMs()
      let record = DataExportRecord(
        exportId: "exp_uitest_001",
        status: .ready,
        requestedAtEpochMs: nowMs,
        readyAtEpochMs: nowMs,
        expiresAtEpochMs: nowMs + 7 * 24 * 60 * 60 * 1_000
      )
      latestRecord = record
      return record
    }

    func fetchLatestExport() async throws(DataExportFailure) -> DataExportRecord? {
      latestRecord
    }

    func downloadExportToTemporaryFile(exportId: String) async throws(DataExportFailure) -> URL {
      let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(exportId).json")
      let payload = Data("{\"export_id\":\"\(exportId)\"}".utf8)
      do {
        try payload.write(to: url, options: .atomic)
        return url
      } catch {
        throw .fileWriteFailed
      }
    }

    nonisolated func cleanupTemporaryExportFile(at fileURL: URL) {
      try? FileManager.default.removeItem(at: fileURL)
    }
  }

  extension AppServiceContainer {
    static func makeUITestV14Container(arguments: [String]) -> AppServiceContainer {
      let skipOnboarding = arguments.contains("--uitest-skip-onboarding")
      OnboardingState.hasCompleted = skipOnboarding
      let isSignedIn = arguments.contains("--uitest-signed-in")
      let isOffline = arguments.contains("--uitest-offline")
      let isForceUpgrade = arguments.contains("--uitest-force-upgrade")
      let authenticator = DevelopmentAccountAuthenticator(initialSignedIn: isSignedIn)
      let base = makeDevelopmentStub(
        authenticator: authenticator,
        epochMsProvider: systemEpochMs,
        initialFavorites: StubPostLibrary.defaultFavorites
      )
      let feedbackStub = UITestFeedbackAndComplaintsStub()
      let exportStub = UITestDataExportStub()
      let region = RegionBundleProfile.resolveHomeRegion()
      let v14Hooks = makeUITestV14Hooks(
        isOffline: isOffline, isForceUpgrade: isForceUpgrade,
        feedbackStub: feedbackStub, exportStub: exportStub)
      return copyContainerForUITest(base: base, region: region, v14Hooks: v14Hooks)
    }

    private static func makeUITestV14Hooks(
      isOffline: Bool, isForceUpgrade: Bool,
      feedbackStub: UITestFeedbackAndComplaintsStub, exportStub: UITestDataExportStub
    ) -> AppV14ServiceHooks {
      AppV14ServiceHooks(
        refreshConfigBundle: { _ in
          ClientConfigRefreshOutcome(
            upgradePolicy: isForceUpgrade ? .force : .none,
            recommendedPromptVersion: nil,
            isServiceMaintenance: false,
            isCrossLangDisabled: false,
            appStoreURL: ForceUpgradeOverlayView.fallbackAppStoreURL
          )
        },
        enforceForceUpgrade: {},
        setShareDiagnosticsEnabled: { _ in },
        flushDiagnosticsOnForeground: {},
        isNetworkOnline: { !isOffline },
        loadStoreProductPrices: { [.plus: "¥28/月", .pro: "¥68/月"] },
        upgradeSubscription: { tier in "已升级为 \(tier.rawValue)。" },
        restoreStorePurchases: { "已恢复购买并同步最新订阅状态。" },
        dataExportService: exportStub,
        feedbackService: feedbackStub,
        complaintService: feedbackStub
      )
    }

    private static func copyContainerForUITest(
      base: AppServiceContainer, region: RegionCode, v14Hooks: AppV14ServiceHooks
    ) -> AppServiceContainer {
      let resetAtMs = systemEpochMs() + 14 * 24 * 60 * 60 * 1_000
      let summary = AccountSummary(
        displayName: "UITest Listener", homeRegion: region, tier: .free,
        signInMethod: .email, accountIdentifier: "uitest@example.com",
        remainingMc: 720, supportCode: "PCR-UITEST-99"
      )
      let profile = RemoteAccountProfileSnapshot(
        summary: summary, remainingMc: 720, remainingQuotaPct: 72,
        quotaResetAtEpochMs: resetAtMs,
        quotaReferenceRates: [
          QuotaReferenceRateDisplay(
            category: "CLOUD_GENERATION", pointsPerUnit: 1, unitKey: "PER_POST")
        ],
        targetLanguageCode: "zh-CN", passthroughLanguageCodes: ["zh-CN"],
        perPostOverride: nil, directorPreferences: nil
      )
      return AppServiceContainer(
        authenticator: base.authenticator, library: base.library, queue: base.queue,
        playbackController: base.playbackController, playbackResumer: base.playbackResumer,
        playbackSeeker: base.playbackSeeker, playbackStarter: base.playbackStarter,
        quotaReserver: base.quotaReserver, quotaGate: base.quotaGate, capturer: base.capturer,
        notices: base.notices, siteSessions: base.siteSessions,
        makeBrowserEngine: base.makeBrowserEngine, epochMsProvider: base.epochMsProvider,
        favoriteStatus: base.favoriteStatus, onAppLaunch: base.onAppLaunch,
        onSignedInRefresh: base.onSignedInRefresh, fetchRemoteProfile: { profile },
        pushRemotePreferences: base.pushRemotePreferences,
        applyEngineLanguagePreferences: base.applyEngineLanguagePreferences,
        restartPlaybackWithPreferences: base.restartPlaybackWithPreferences,
        measureStorageUsage: base.measureStorageUsage, clearAudioCache: base.clearAudioCache,
        clearLocalData: base.clearLocalData, applyTelemetryRegion: base.applyTelemetryRegion,
        runConnectivityCheck: base.runConnectivityCheck,
        loadDiagnosticEvents: base.loadDiagnosticEvents,
        exportDiagnosticSummary: base.exportDiagnosticSummary,
        clearDiagnosticEvents: base.clearDiagnosticEvents,
        activateLocalUserState: base.activateLocalUserState,
        deactivateLocalUserState: base.deactivateLocalUserState,
        persistLocalUserPreferences: base.persistLocalUserPreferences,
        v14: v14Hooks
      )
    }
  }
#endif
