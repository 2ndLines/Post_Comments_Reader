import Combine
import SharedKit
import SwiftUI

@MainActor
final class SettingsViewModel: ObservableObject {
  @Published private(set) var sites: [SiteSessionSummary] = []
  @Published private(set) var isConfirmingErase = false
  @Published private(set) var errorMessage: String?
  @Published var preferences = SettingsPreferences()
  @Published private(set) var summary: AccountSummary?
  /// Opens a legal or support page in the in-app browser.
  var onOpenDocument: (SettingsDocument) -> Void = { _ in }
  /// Development stand-in: the account service does not report how the user signed in yet.
  var signInMethodTitle: String { SettingsCopy.signInMethodApple }

  private let account: any AccountAuthenticating
  private let siteSessions: any SiteSessionManaging

  init(account: any AccountAuthenticating, siteSessions: any SiteSessionManaging) {
    self.account = account
    self.siteSessions = siteSessions
  }

  var sections: [SettingsSection] { SettingsSection.allCases }
  var preferredColorScheme: ColorScheme? { preferences.appearance.colorScheme }

  func loadAccount() async {
    if case .signedIn(let account) = await account.currentPhase() { summary = account }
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

  func signOut() async { await account.signOut() }

  func requestErase() { isConfirmingErase = true }
  func cancelErase() { isConfirmingErase = false }

  func confirmErase() async {
    guard isConfirmingErase else { return }
    isConfirmingErase = false
    do {
      try await account.eraseAccountAndLocalData()
      errorMessage = nil
    } catch {
      errorMessage = SettingsCopy.failed
    }
  }
}
