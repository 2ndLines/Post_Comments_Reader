import Foundation
import Security
import SharedKit

/// Wraps `SystemKeychainVault` and falls back to a simulator-only private file vault ONLY on
/// unsigned iOS Simulator builds where Keychain returns `errSecMissingEntitlement` (-34018),
/// so encrypted posts and audio caches remain readable across app restarts during simulator testing.
actor SimulatorResilientKeychainVault: KeychainStoring {
  private let primary: any KeychainStoring
  private let fallbackFileURL: URL?
  private var memoryStore: [String: Data] = [:]
  private var hasLoadedFallbackFile = false
  private var useFallback = false

  init(
    primary: any KeychainStoring = SystemKeychainVault(),
    fallbackFileURL: URL? = SimulatorResilientKeychainVault.defaultFallbackURL()
  ) {
    self.primary = primary
    self.fallbackFileURL = fallbackFileURL
  }

  func saveSecret(_ data: Data, accountKey: String) async throws(StorageSecurityError) {
    if useFallback {
      saveFallback(data, accountKey: accountKey)
      return
    }
    do {
      try await primary.saveSecret(data, accountKey: accountKey)
    } catch .keychainOperationFailed(let status) where status == errSecMissingEntitlement {
      useFallback = true
      saveFallback(data, accountKey: accountKey)
    }
  }

  func loadSecret(accountKey: String) async throws(StorageSecurityError) -> Data? {
    if useFallback {
      return loadFallback(accountKey: accountKey)
    }
    do {
      return try await primary.loadSecret(accountKey: accountKey)
    } catch .keychainOperationFailed(let status) where status == errSecMissingEntitlement {
      useFallback = true
      return loadFallback(accountKey: accountKey)
    }
  }

  func deleteSecret(accountKey: String) async throws(StorageSecurityError) {
    if useFallback {
      deleteFallback(accountKey: accountKey)
      return
    }
    do {
      try await primary.deleteSecret(accountKey: accountKey)
    } catch .keychainOperationFailed(let status) where status == errSecMissingEntitlement {
      useFallback = true
      deleteFallback(accountKey: accountKey)
    }
  }

  func wipeAllSecrets() async throws(StorageSecurityError) {
    if useFallback {
      wipeFallback()
      return
    }
    do {
      try await primary.wipeAllSecrets()
    } catch .keychainOperationFailed(let status) where status == errSecMissingEntitlement {
      useFallback = true
      wipeFallback()
    }
  }

  private func loadFallback(accountKey: String) -> Data? {
    loadDiskStoreIfNeeded()
    return memoryStore[accountKey]
  }

  private func saveFallback(_ data: Data, accountKey: String) {
    loadDiskStoreIfNeeded()
    memoryStore[accountKey] = data
    persistDiskStore()
  }

  private func deleteFallback(accountKey: String) {
    loadDiskStoreIfNeeded()
    memoryStore.removeValue(forKey: accountKey)
    persistDiskStore()
  }

  private func wipeFallback() {
    hasLoadedFallbackFile = true
    memoryStore.removeAll()
    if let url = fallbackFileURL {
      try? FileManager.default.removeItem(at: url)
    }
  }

  private func loadDiskStoreIfNeeded() {
    guard !hasLoadedFallbackFile else { return }
    hasLoadedFallbackFile = true
    guard let url = fallbackFileURL,
      let raw = try? Data(contentsOf: url),
      let decoded = try? JSONDecoder().decode([String: Data].self, from: raw)
    else { return }
    memoryStore = decoded
  }

  private func persistDiskStore() {
    guard let url = fallbackFileURL else { return }
    let dir = url.deletingLastPathComponent()
    try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    if let encoded = try? JSONEncoder().encode(memoryStore) {
      try? encoded.write(to: url, options: [.atomic])
    }
  }

  private static func defaultFallbackURL() -> URL? {
    #if targetEnvironment(simulator)
      let base =
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        ?? FileManager.default.temporaryDirectory
      return
        base
        .appendingPathComponent("PostCommentsReader", isDirectory: true)
        .appendingPathComponent("sim_keychain_fallback.json")
    #else
      return nil
    #endif
  }
}
