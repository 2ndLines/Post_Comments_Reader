import CryptoKit
import Foundation
import SharedKit

/// Account-scoped AES-256-GCM encrypted local persistence for recommended/favorite/playlist lists,
/// user preferences, notices, and strictly device-local playback resume positions.
actor EncryptedLocalUserStateStore: PlaybackPositionPersisting {
  private static let keyAccount = "local.user.state.dek.v1"
  private static let defaultScopeId = "default"
  private static let maxStoredPositions = 500

  private let directory: URL
  private let keychain: any KeychainStoring
  private let encoder = JSONEncoder()
  private let decoder = JSONDecoder()

  private var activeScopeId: String = EncryptedLocalUserStateStore.defaultScopeId
  private var cachedState = PersistedLocalUserState()
  private var isLoaded = false

  init(directory: URL, keychain: any KeychainStoring) throws(StorageSecurityError) {
    self.directory = directory
    self.keychain = keychain
    try Self.prepareProtectedDirectory(directory)
  }

  func activateAccount(accountId: String?) async {
    let trimmed = accountId?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
    let nextScope = trimmed.isEmpty ? Self.defaultScopeId : trimmed
    guard nextScope != activeScopeId || !isLoaded else { return }
    activeScopeId = nextScope
    isLoaded = false
    cachedState = PersistedLocalUserState()
    await loadCurrentScopeIfNeeded()
  }

  func deactivateAccount() {
    activeScopeId = Self.defaultScopeId
    isLoaded = false
    cachedState = PersistedLocalUserState()
  }

  func loadLibrarySnapshot() async -> PersistedLibrarySnapshot {
    await loadCurrentScopeIfNeeded()
    return cachedState.library
  }

  func saveLibrarySnapshot(_ snapshot: PersistedLibrarySnapshot) async {
    await loadCurrentScopeIfNeeded()
    cachedState.library = snapshot
    await persistCurrentScope()
  }

  func loadQueueSnapshot() async -> PersistedQueueSnapshot {
    await loadCurrentScopeIfNeeded()
    return cachedState.queue
  }

  func saveQueueSnapshot(_ snapshot: PersistedQueueSnapshot) async {
    await loadCurrentScopeIfNeeded()
    cachedState.queue = snapshot
    await persistCurrentScope()
  }

  func loadUserPreferences() async -> PersistedUserPreferences? {
    await loadCurrentScopeIfNeeded()
    return cachedState.preferences
  }

  func saveUserPreferences(_ preferences: PersistedUserPreferences) async {
    await loadCurrentScopeIfNeeded()
    cachedState.preferences = preferences
    await persistCurrentScope()
  }

  func loadNotices() async -> [AppNotice] {
    await loadCurrentScopeIfNeeded()
    return cachedState.notices
  }

  func saveNotices(_ notices: [AppNotice]) async {
    await loadCurrentScopeIfNeeded()
    cachedState.notices = Array(notices.prefix(50))
    await persistCurrentScope()
  }

  func savePosition(_ record: PlaybackPositionRecord) async {
    await loadCurrentScopeIfNeeded()
    cachedState.playbackPositions[record.postId] = record
    if cachedState.playbackPositions.count > Self.maxStoredPositions {
      let trimmed = cachedState.playbackPositions.values
        .sorted { $0.updatedAtEpochMs > $1.updatedAtEpochMs }
        .prefix(Self.maxStoredPositions)
      cachedState.playbackPositions = Dictionary(
        uniqueKeysWithValues: trimmed.map { ($0.postId, $0) })
    }
    await persistCurrentScope()
  }

  func loadPosition(postId: String) async -> PlaybackPositionRecord? {
    await loadCurrentScopeIfNeeded()
    return cachedState.playbackPositions[postId]
  }

  func clearPosition(postId: String) async {
    await loadCurrentScopeIfNeeded()
    guard cachedState.playbackPositions.removeValue(forKey: postId) != nil else { return }
    await persistCurrentScope()
  }

  func clearAllPositions() async {
    await loadCurrentScopeIfNeeded()
    guard !cachedState.playbackPositions.isEmpty else { return }
    cachedState.playbackPositions.removeAll()
    await persistCurrentScope()
  }

  func shredAllUserState() async {
    cachedState = PersistedLocalUserState()
    isLoaded = true
    try? await keychain.deleteSecret(accountKey: Self.keyAccount)
    let fileManager = FileManager.default
    if let items = try? fileManager.contentsOfDirectory(
      at: directory, includingPropertiesForKeys: nil)
    {
      for item in items {
        try? fileManager.removeItem(at: item)
      }
    }
  }

  private func loadCurrentScopeIfNeeded() async {
    guard !isLoaded else { return }
    isLoaded = true
    let fileURL = stateFileURL(for: activeScopeId)
    guard FileManager.default.fileExists(atPath: fileURL.path),
      let keyRaw = try? await keychain.loadSecret(accountKey: Self.keyAccount),
      let encrypted = try? Data(contentsOf: fileURL),
      let box = try? AES.GCM.SealedBox(combined: encrypted),
      let plaintext = try? AES.GCM.open(
        box, using: SymmetricKey(data: keyRaw), authenticating: Self.scopeAAD(activeScopeId)),
      let decoded = try? decoder.decode(PersistedLocalUserState.self, from: plaintext)
    else {
      cachedState = PersistedLocalUserState()
      return
    }
    cachedState = decoded
  }

  private func persistCurrentScope() async {
    guard let key = try? await obtainOrCreateKey(),
      let encoded = try? encoder.encode(cachedState),
      let sealed = try? AES.GCM.seal(
        encoded, using: key, authenticating: Self.scopeAAD(activeScopeId)),
      let combined = sealed.combined
    else { return }
    let fileURL = stateFileURL(for: activeScopeId)
    try? combined.write(
      to: fileURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
  }

  private func obtainOrCreateKey() async throws(StorageSecurityError) -> SymmetricKey {
    if let existing = try await keychain.loadSecret(accountKey: Self.keyAccount) {
      return SymmetricKey(data: existing)
    }
    let generated = SymmetricKey(size: .bits256)
    let raw = generated.withUnsafeBytes { Data($0) }
    try await keychain.saveSecret(raw, accountKey: Self.keyAccount)
    return generated
  }

  private func stateFileURL(for scopeId: String) -> URL {
    let digest = SHA256.hash(data: Data(scopeId.utf8))
    let tag = digest.prefix(8).map { String(format: "%02x", $0) }.joined()
    return directory.appendingPathComponent("user_state_\(tag).enc")
  }

  private static func scopeAAD(_ scopeId: String) -> Data {
    Data("pcr.local.user_state.v1|\(scopeId)".utf8)
  }

  private static func prepareProtectedDirectory(_ url: URL) throws(StorageSecurityError) {
    do {
      try FileManager.default.createDirectory(
        at: url,
        withIntermediateDirectories: true,
        attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
      )
      var mutable = url
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try mutable.setResourceValues(values)
    } catch {
      throw .ioFailure(reason: "Failed to configure encrypted user state directory")
    }
  }
}
