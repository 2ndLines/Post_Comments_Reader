import Combine
import SharedKit
import SwiftUI
import UserNotifications

enum NotificationPermissionStatus: Equatable {
  case notDetermined, allowed, denied
  var title: String {
    switch self {
    case .notDetermined: return SettingsCopy.permissionNotDetermined
    case .allowed: return SettingsCopy.permissionAllowed
    case .denied: return SettingsCopy.permissionDenied
    }
  }
}

@MainActor
final class SettingsViewModel: ObservableObject {
  private nonisolated static let zeroStorage = StorageUsageSnapshot(
    audioCacheBytes: 0, totalLocalBytes: 0)

  @Published private(set) var sites: [SiteSessionSummary] = []
  @Published private(set) var isConfirmingErase = false
  @Published private(set) var isConfirmingSignOut = false
  @Published private(set) var cacheUsedMb = 0.0
  @Published private(set) var totalUsedMb = 0.0
  @Published private(set) var notificationPermission: NotificationPermissionStatus = .notDetermined
  @Published var activeDocument: SettingsDocument?
  let cacheMaxMb = 100.0
  let totalMaxMb = 400.0
  @Published private(set) var errorMessage: String?
  @Published var preferences = SettingsPreferences() {
    didSet {
      guard !isApplyingRemoteProfile, preferences != oldValue else { return }
      let snapshot = preferences
      Task { await onPreferencesChanged(snapshot) }
    }
  }
  @Published private(set) var summary: AccountSummary?
  @Published private(set) var remainingQuotaPct: Int?
  @Published private(set) var quotaResetAtEpochMs: Int64?
  @Published private(set) var quotaReferenceRates: [QuotaReferenceRateDisplay] = []
  @Published private(set) var storeProductPrices: [SubscriptionTier: String] = [:]
  @Published private(set) var subscriptionDowngradeNotice: String?
  @Published private(set) var connectivityCheck: ConnectivityCheckSnapshot?
  @Published private(set) var diagnosticEvents: [SanitizedDiagnosticEvent] = []
  @Published private(set) var isCheckingConnectivity = false
  @Published private(set) var diagnosticsNotice: String?

  var onOpenDocument: (SettingsDocument) -> Void = { _ in }
  var onRefreshRemoteProfile: () async -> Void = {}
  var onPreferencesChanged: (SettingsPreferences) async -> Void = { _ in }
  var onUpgradeTier: (SubscriptionTier) async -> String? = { _ in nil }
  var onLoadProductPrices: () async -> [SubscriptionTier: String] = { [:] }
  var onRestoreStorePurchases: (() async -> String)?
  var onEmitAppNotice: (AppNoticeKind, String?) async -> Void = { _, _ in }
  var onSubscriptionDowngradeNotice: (String) -> Void = { _ in }
  var onMeasureStorage: () async -> StorageUsageSnapshot = { zeroStorage }
  var onClearAudioCache: () async -> StorageUsageSnapshot = { zeroStorage }
  var onClearLocalData: () async -> StorageUsageSnapshot = { zeroStorage }
  var onRunConnectivityCheck: () async -> ConnectivityCheckSnapshot = {
    ConnectivityCheckSnapshot(
      checkedAtEpochMs: 0, networkState: .healthy, networkSummary: String(appLocalized: "已连接网络"),
      serviceState: .healthy, serviceSummary: String(appLocalized: "服务连接正常"), serviceLatencyMs: 0,
      storageState: .healthy, storageSummary: String(appLocalized: "本机加密存储正常"),
      activeRegion: .cnRegion, telemetryModeSummary: String(appLocalized: "仅本机 MetricKit（境内合规）"))
  }
  var onLoadDiagnosticEvents: () async -> [SanitizedDiagnosticEvent] = { [] }
  var onExportDiagnosticSummary: (RegionCode, ConnectivityCheckSnapshot?) async -> String =
    SettingsViewModel.defaultDiagnosticExport
  var onClearDiagnosticEvents: () async -> Void = {}

  var signInMethodTitle: String {
    summary?.signInMethod == .apple
      ? SettingsCopy.signInMethodApple : SettingsCopy.signInMethodEmail
  }
  var sections: [SettingsSection] { SettingsSection.allCases }
  var preferredColorScheme: ColorScheme? { preferences.appearance.colorScheme }
  var hasSites: Bool { !sites.isEmpty }

  private let account: any AccountAuthenticating
  private let siteSessions: any SiteSessionManaging
  private var isApplyingRemoteProfile = false

  init(account: any AccountAuthenticating, siteSessions: any SiteSessionManaging) {
    self.account = account
    self.siteSessions = siteSessions
  }

  func openDocument(_ document: SettingsDocument) {
    activeDocument = document
    onOpenDocument(document)
  }
  func loadAccount() async {
    if case .signedIn(let account) = await account.currentPhase() { summary = account }
    await onRefreshRemoteProfile()
  }
  func loadStoreProductPrices() async {
    let loaded = await onLoadProductPrices()
    if !loaded.isEmpty { storeProductPrices = loaded }
  }
  @discardableResult
  func upgradeSubscription(to tier: SubscriptionTier) async -> String? {
    let message = await onUpgradeTier(tier)
    await loadAccount()
    return message
  }
  func refreshStorageUsage() async { applyStorage(await onMeasureStorage()) }
  func clearAudioCache() async { applyStorage(await onClearAudioCache()) }
  func clearLocalData() async { applyStorage(await onClearLocalData()) }
  private func applyStorage(_ usage: StorageUsageSnapshot) {
    cacheUsedMb = usage.audioCacheMb
    totalUsedMb = usage.totalLocalMb
  }
  func refreshNotificationPermission() async {
    let settings = await UNUserNotificationCenter.current().notificationSettings()
    switch settings.authorizationStatus {
    case .authorized, .provisional, .ephemeral: notificationPermission = .allowed
    case .denied: notificationPermission = .denied
    case .notDetermined: notificationPermission = .notDetermined
    @unknown default: notificationPermission = .notDetermined
    }
  }
  func handleNotificationPermissionTap() async {
    if notificationPermission == .notDetermined {
      _ = try? await UNUserNotificationCenter.current().requestAuthorization(
        options: [.alert, .sound, .badge])
      await refreshNotificationPermission()
    } else if let url = URL(string: UIApplication.openSettingsURLString) {
      await UIApplication.shared.open(url)
    }
  }
  func restorePurchases() async -> String {
    if let onRestoreStorePurchases {
      let result = await onRestoreStorePurchases()
      await loadAccount()
      return result
    }
    await loadAccount()
    let tierName = summary?.tier.rawValue ?? SubscriptionTier.free.rawValue
    return String(appLocalized: "已完成订阅状态核验，当前方案为 \(tierName)。")
  }
  func applyPersistedPreferences(_ persisted: SettingsPreferences) {
    isApplyingRemoteProfile = true
    defer { isApplyingRemoteProfile = false }
    preferences = persisted
  }
  func applyRemoteProfile(
    summary nextSummary: AccountSummary,
    remainingMc nextMc: Int? = nil,
    targetLanguageCode: String?,
    passthroughLanguageCodes: Set<String>?,
    remainingQuotaPct nextRemainingQuotaPct: Int? = nil,
    quotaResetAtEpochMs nextQuotaResetAtEpochMs: Int64? = nil,
    quotaReferenceRates nextQuotaReferenceRates: [QuotaReferenceRateDisplay]? = nil
  ) {
    let previousTier = summary?.tier
    let effectiveMc = max(0, nextMc ?? nextSummary.remainingMc)
    summary = AccountSummary(
      displayName: nextSummary.displayName, homeRegion: nextSummary.homeRegion,
      tier: nextSummary.tier, signInMethod: nextSummary.signInMethod,
      accountIdentifier: nextSummary.accountIdentifier, remainingMc: effectiveMc,
      supportCode: nextSummary.supportCode)
    if let nextRemainingQuotaPct {
      remainingQuotaPct =
        effectiveMc <= 0 ? 0 : QuotaDisplayFormatter.clampedPercentage(nextRemainingQuotaPct)
    } else if effectiveMc <= 0 {
      remainingQuotaPct = 0
    }
    if let nextQuotaResetAtEpochMs { quotaResetAtEpochMs = nextQuotaResetAtEpochMs }
    if let nextQuotaReferenceRates { quotaReferenceRates = nextQuotaReferenceRates }
    emitDowngradeNoticeIfNeeded(previousTier: previousTier, nextTier: nextSummary.tier)
    applyRemoteLanguagePreferences(targetLanguageCode, passthroughLanguageCodes)
  }
  private func emitDowngradeNoticeIfNeeded(
    previousTier: SubscriptionTier?, nextTier: SubscriptionTier
  ) {
    guard let previousTier, SubscriptionPlan.rank(nextTier) < SubscriptionPlan.rank(previousTier)
    else { return }
    let clampedPct = QuotaDisplayFormatter.clampedPercentage(remainingQuotaPct ?? 0)
    let notice = String(
      appLocalized: "订阅方案已调整为 \(nextTier.rawValue)，当前剩余额度 \(clampedPct)%。")
    subscriptionDowngradeNotice = notice
    onSubscriptionDowngradeNotice(notice)
    let kind: AppNoticeKind = clampedPct == 0 ? .quotaExhausted : .quotaLow
    Task { await onEmitAppNotice(kind, notice) }
  }
  private func applyRemoteLanguagePreferences(
    _ targetLanguageCode: String?, _ passthroughLanguageCodes: Set<String>?
  ) {
    isApplyingRemoteProfile = true
    defer { isApplyingRemoteProfile = false }
    if let targetLanguageCode, !targetLanguageCode.isEmpty,
      preferences.targetLanguageCode != targetLanguageCode
    {
      preferences.targetLanguageCode = targetLanguageCode
    }
    if let passthroughLanguageCodes,
      preferences.passthroughLanguageCodes != passthroughLanguageCodes
    {
      preferences.passthroughLanguageCodes = passthroughLanguageCodes
    }
  }
  func refreshSites() async { sites = await siteSessions.signedInSites() }
  func signOutOfAllSites() async { for site in sites { await signOutOfSite(site) } }
  func requestSignOut() { isConfirmingSignOut = true }
  func cancelSignOut() { isConfirmingSignOut = false }
  func signOut() async {
    isConfirmingSignOut = false
    await account.signOut()
  }
  func requestErase() { isConfirmingErase = true }
  func cancelErase() { isConfirmingErase = false }
  func signOutOfSite(_ site: SiteSessionSummary) async {
    do {
      try await siteSessions.signOutOfSite(domain: site.domain)
      errorMessage = nil
    } catch { errorMessage = SettingsCopy.failed }
    await refreshSites()
  }
  func confirmErase() async {
    guard isConfirmingErase else { return }
    isConfirmingErase = false
    do {
      try await account.eraseAccountAndLocalData()
      await clearLocalData()
      preferences = SettingsPreferences()
      errorMessage = nil
    } catch { errorMessage = SettingsCopy.failed }
  }
  func refreshDiagnostics() async {
    isCheckingConnectivity = true
    diagnosticsNotice = nil
    defer { isCheckingConnectivity = false }
    connectivityCheck = await onRunConnectivityCheck()
    diagnosticEvents = await onLoadDiagnosticEvents()
  }
  func copyDiagnosticsSummary() async {
    let region = summary?.homeRegion ?? connectivityCheck?.activeRegion ?? .cnRegion
    UIPasteboard.general.string = await onExportDiagnosticSummary(region, connectivityCheck)
    diagnosticsNotice = SettingsCopy.copiedDiagnosticsHint
  }
  func clearDiagnostics() async {
    await onClearDiagnosticEvents()
    diagnosticEvents = await onLoadDiagnosticEvents()
    diagnosticsNotice = nil
  }
}
