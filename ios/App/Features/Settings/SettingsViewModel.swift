import Combine
import SharedKit
import SwiftUI

@MainActor
final class SettingsViewModel: ObservableObject {
  @Published private(set) var sites: [SiteSessionSummary] = []
  @Published private(set) var isConfirmingErase = false
  @Published private(set) var isConfirmingSignOut = false
  /// Development figures until real storage accounting is wired.
  @Published private(set) var cacheUsedMb = 38.0
  @Published private(set) var totalUsedMb = 126.0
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
  /// Opens a legal or support page in the in-app browser.
  var onOpenDocument: (SettingsDocument) -> Void = { _ in }
  var onRefreshRemoteProfile: () async -> Void = {}
  var onPreferencesChanged: (SettingsPreferences) async -> Void = { _ in }
  /// Development stand-in: the account service does not report how the user signed in yet.
  var signInMethodTitle: String { SettingsCopy.signInMethodApple }

  private let account: any AccountAuthenticating
  private let siteSessions: any SiteSessionManaging
  private var isApplyingRemoteProfile = false

  init(account: any AccountAuthenticating, siteSessions: any SiteSessionManaging) {
    self.account = account
    self.siteSessions = siteSessions
  }

  var sections: [SettingsSection] { SettingsSection.allCases }
  var preferredColorScheme: ColorScheme? { preferences.appearance.colorScheme }

  func loadAccount() async {
    await onRefreshRemoteProfile()
    if case .signedIn(let account) = await account.currentPhase() { summary = account }
  }

  func applyRemoteProfile(
    summary nextSummary: AccountSummary,
    targetLanguageCode: String?,
    passthroughLanguageCodes: Set<String>?
  ) {
    summary = nextSummary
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
  var hasSites: Bool { !sites.isEmpty }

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

  func clearAudioCache() {
    totalUsedMb = max(0, totalUsedMb - cacheUsedMb)
    cacheUsedMb = 0
  }

  func clearLocalData() {
    cacheUsedMb = 0
    totalUsedMb = 0
  }

  func requestErase() { isConfirmingErase = true }
  func cancelErase() { isConfirmingErase = false }

  func confirmErase() async {
    guard isConfirmingErase else { return }
    isConfirmingErase = false
    do {
      try await account.eraseAccountAndLocalData()
      clearLocalData()
      preferences = SettingsPreferences()
      errorMessage = nil
    } catch {
      errorMessage = SettingsCopy.failed
    }
  }
}
