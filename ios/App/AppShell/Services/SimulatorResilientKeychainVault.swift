import Foundation
import Security
import SharedKit

/// Wraps `SystemKeychainVault` and falls back to an in-memory vault ONLY on unsigned iOS Simulator
/// builds where Keychain returns `errSecMissingEntitlement` (-34018). Never touches UserDefaults,
/// SQLite, or shared containers, and is never used on physical devices.
actor SimulatorResilientKeychainVault: KeychainStoring {
  private let primary: any KeychainStoring
  private let fallback: InMemoryKeychainVault
  private var useMemoryFallback = false

  init(
    primary: any KeychainStoring = SystemKeychainVault(),
    fallback: InMemoryKeychainVault = InMemoryKeychainVault()
  ) {
    self.primary = primary
    self.fallback = fallback
  }

  func saveSecret(_ data: Data, accountKey: String) async throws(StorageSecurityError) {
    if useMemoryFallback {
      try await fallback.saveSecret(data, accountKey: accountKey)
      return
    }
    do {
      try await primary.saveSecret(data, accountKey: accountKey)
    } catch .keychainOperationFailed(let status) where status == errSecMissingEntitlement {
      useMemoryFallback = true
      try await fallback.saveSecret(data, accountKey: accountKey)
    }
  }

  func loadSecret(accountKey: String) async throws(StorageSecurityError) -> Data? {
    if useMemoryFallback {
      return try await fallback.loadSecret(accountKey: accountKey)
    }
    do {
      return try await primary.loadSecret(accountKey: accountKey)
    } catch .keychainOperationFailed(let status) where status == errSecMissingEntitlement {
      useMemoryFallback = true
      return try await fallback.loadSecret(accountKey: accountKey)
    }
  }

  func deleteSecret(accountKey: String) async throws(StorageSecurityError) {
    if useMemoryFallback {
      try await fallback.deleteSecret(accountKey: accountKey)
      return
    }
    do {
      try await primary.deleteSecret(accountKey: accountKey)
    } catch .keychainOperationFailed(let status) where status == errSecMissingEntitlement {
      useMemoryFallback = true
      try await fallback.deleteSecret(accountKey: accountKey)
    }
  }

  func wipeAllSecrets() async throws(StorageSecurityError) {
    if useMemoryFallback {
      try await fallback.wipeAllSecrets()
      return
    }
    do {
      try await primary.wipeAllSecrets()
    } catch .keychainOperationFailed(let status) where status == errSecMissingEntitlement {
      useMemoryFallback = true
      try await fallback.wipeAllSecrets()
    }
  }
}
