import Foundation
import SharedKit

/// Stores the per-install sentinel that iOS wipes automatically on uninstall.
protocol InstallSentinelStoring: Sendable {
  func hasSentinel(forKey key: String) async -> Bool
  func markSentinel(forKey key: String) async
}

/// `UserDefaults`-backed install sentinel store that avoids capturing a non-Sendable instance.
struct UserDefaultsInstallSentinelStore: InstallSentinelStoring {
  private let suiteName: String?

  init(suiteName: String? = nil) {
    self.suiteName = suiteName
  }

  func hasSentinel(forKey key: String) async -> Bool {
    resolveDefaults().bool(forKey: key)
  }

  func markSentinel(forKey key: String) async {
    resolveDefaults().set(true, forKey: key)
  }

  private func resolveDefaults() -> UserDefaults {
    suiteName.flatMap(UserDefaults.init(suiteName:)) ?? .standard
  }
}

/// Wipes residual Keychain entries and local encrypted data on first launch after a fresh install
/// or reinstall (PRD v1.4 `IOS-AUTH-06`), before `BffSessionStore` reads any persisted session.
actor FreshInstallKeychainCleaner {
  static let sentinelKey = "pcr.install.sentinel.v1"

  private let sentinelStore: any InstallSentinelStoring
  private let keychain: any KeychainStoring
  private let sessionStore: BffSessionStore
  private let siteSessions: any SiteSessionManaging
  private let postStore: any EncryptedPostStoring
  private let onEraseLocalStorage: @Sendable () async -> Void

  init(
    sentinelStore: any InstallSentinelStoring = UserDefaultsInstallSentinelStore(),
    keychain: any KeychainStoring,
    sessionStore: BffSessionStore,
    siteSessions: any SiteSessionManaging,
    postStore: any EncryptedPostStoring,
    onEraseLocalStorage: @escaping @Sendable () async -> Void = {}
  ) {
    self.sentinelStore = sentinelStore
    self.keychain = keychain
    self.sessionStore = sessionStore
    self.siteSessions = siteSessions
    self.postStore = postStore
    self.onEraseLocalStorage = onEraseLocalStorage
  }

  @discardableResult
  func cleanIfFreshInstall() async -> Bool {
    if await sentinelStore.hasSentinel(forKey: Self.sentinelKey) {
      return false
    }
    let sites = await siteSessions.signedInSites()
    for site in sites {
      try? await siteSessions.signOutOfSite(domain: site.domain)
    }
    try? await postStore.performCryptoShredding(scope: .allLocalUserData)
    await onEraseLocalStorage()
    await sessionStore.clearSession()
    try? await keychain.deleteSecret(accountKey: BffSessionStore.sessionAccountKey)
    try? await keychain.wipeAllSecrets()
    await sentinelStore.markSentinel(forKey: Self.sentinelKey)
    return true
  }
}
