import Combine
import SharedKit
import SwiftUI
import UserNotifications

enum NotificationPermissionStatus: Equatable {
  case notDetermined
  case allowed
  case denied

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
  @Published private(set) var sites: [SiteSessionSummary] = []
  @Published private(set) var isConfirmingErase = false
  @Published private(set) var isConfirmingSignOut = false
  @Published private(set) var cacheUsedMb = 0.0
  @Published private(set) var totalUsedMb = 0.0
  @Published private(set) var remainingQuotaMs: Int?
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
  @Published private(set) var connectivityCheck: ConnectivityCheckSnapshot?
  @Published private(set) var diagnosticEvents: [SanitizedDiagnosticEvent] = []
  @Published private(set) var isCheckingConnectivity = false
  @Published private(set) var diagnosticsNotice: String?

  var onOpenDocument: (SettingsDocument) -> Void = { _ in }
  var onRefreshRemoteProfile: () async -> Void = {}
  var onPreferencesChanged: (SettingsPreferences) async -> Void = { _ in }
  var onMeasureStorage: () async -> StorageUsageSnapshot = {
    StorageUsageSnapshot(audioCacheBytes: 0, totalLocalBytes: 0)
  }
  var onClearAudioCache: () async -> StorageUsageSnapshot = {
    StorageUsageSnapshot(audioCacheBytes: 0, totalLocalBytes: 0)
  }
  var onClearLocalData: () async -> StorageUsageSnapshot = {
    StorageUsageSnapshot(audioCacheBytes: 0, totalLocalBytes: 0)
  }
  var onRunConnectivityCheck: () async -> ConnectivityCheckSnapshot = {
    ConnectivityCheckSnapshot(
      checkedAtEpochMs: 0,
      networkState: .healthy,
      networkSummary: String(appLocalized: "已连接网络"),
      serviceState: .healthy,
      serviceSummary: String(appLocalized: "服务连接正常"),
      serviceLatencyMs: 0,
      storageState: .healthy,
      storageSummary: String(appLocalized: "本机加密存储正常"),
      activeRegion: .cnRegion,
      telemetryModeSummary: String(appLocalized: "仅本机 MetricKit（境内合规）")
    )
  }
  var onLoadDiagnosticEvents: () async -> [SanitizedDiagnosticEvent] = { [] }
  var onExportDiagnosticSummary: (RegionCode, ConnectivityCheckSnapshot?) async -> String =
    SettingsViewModel.defaultDiagnosticExport
  var onClearDiagnosticEvents: () async -> Void = {}

  var signInMethodTitle: String {
    summary?.signInMethod == .apple
      ? SettingsCopy.signInMethodApple : SettingsCopy.signInMethodEmail
  }

  private let account: any AccountAuthenticating
  private let siteSessions: any SiteSessionManaging
  private var isApplyingRemoteProfile = false

  init(account: any AccountAuthenticating, siteSessions: any SiteSessionManaging) {
    self.account = account
    self.siteSessions = siteSessions
  }

  var sections: [SettingsSection] { SettingsSection.allCases }
  var preferredColorScheme: ColorScheme? { preferences.appearance.colorScheme }
  var hasSites: Bool { !sites.isEmpty }

  func openDocument(_ document: SettingsDocument) {
    activeDocument = document
    onOpenDocument(document)
  }

  func loadAccount() async {
    await onRefreshRemoteProfile()
    if case .signedIn(let account) = await account.currentPhase() { summary = account }
  }

  func refreshStorageUsage() async {
    let usage = await onMeasureStorage()
    cacheUsedMb = usage.audioCacheMb
    totalUsedMb = usage.totalLocalMb
  }

  func refreshNotificationPermission() async {
    let settings = await UNUserNotificationCenter.current().notificationSettings()
    switch settings.authorizationStatus {
    case .authorized, .provisional, .ephemeral:
      notificationPermission = .allowed
    case .denied:
      notificationPermission = .denied
    case .notDetermined:
      notificationPermission = .notDetermined
    @unknown default:
      notificationPermission = .notDetermined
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
    remainingQuotaMs nextQuotaMs: Int? = nil,
    targetLanguageCode: String?,
    passthroughLanguageCodes: Set<String>?
  ) {
    summary = nextSummary
    if let nextQuotaMs { remainingQuotaMs = max(0, nextQuotaMs) }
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

  func signOutOfSite(_ site: SiteSessionSummary) async {
    do {
      try await siteSessions.signOutOfSite(domain: site.domain)
      errorMessage = nil
    } catch {
      errorMessage = SettingsCopy.failed
    }
    await refreshSites()
  }

  func signOutOfAllSites() async {
    for site in sites { await signOutOfSite(site) }
  }

  func requestSignOut() { isConfirmingSignOut = true }
  func cancelSignOut() { isConfirmingSignOut = false }

  func signOut() async {
    isConfirmingSignOut = false
    await account.signOut()
  }

  func clearAudioCache() async {
    let usage = await onClearAudioCache()
    cacheUsedMb = usage.audioCacheMb
    totalUsedMb = usage.totalLocalMb
  }

  func clearLocalData() async {
    let usage = await onClearLocalData()
    cacheUsedMb = usage.audioCacheMb
    totalUsedMb = usage.totalLocalMb
  }

  func requestErase() { isConfirmingErase = true }
  func cancelErase() { isConfirmingErase = false }

  func confirmErase() async {
    guard isConfirmingErase else { return }
    isConfirmingErase = false
    do {
      try await account.eraseAccountAndLocalData()
      await clearLocalData()
      preferences = SettingsPreferences()
      errorMessage = nil
    } catch {
      errorMessage = SettingsCopy.failed
    }
  }

  static func formatMegabytes(_ valueMb: Double) -> String {
    if valueMb <= 0.05 { return "0 MB" }
    if valueMb < 10 { return String(format: "%.1f MB", valueMb) }
    return "\(Int(valueMb.rounded())) MB"
  }

  private static func defaultDiagnosticExport(
    _ region: RegionCode, _ check: ConnectivityCheckSnapshot?
  ) async -> String {
    _ = region
    _ = check
    return ""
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
    let text = await onExportDiagnosticSummary(region, connectivityCheck)
    UIPasteboard.general.string = text
    diagnosticsNotice = SettingsCopy.copiedDiagnosticsHint
  }

  func clearDiagnostics() async {
    await onClearDiagnosticEvents()
    diagnosticEvents = await onLoadDiagnosticEvents()
    diagnosticsNotice = nil
  }
}
