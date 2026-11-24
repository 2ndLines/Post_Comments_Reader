import CryptoKit
import Foundation
import SharedKit

private struct CachedSegmentEntry: Sendable {
  let segmentId: String
  let postId: String
  let fileUrl: URL
  let byteSize: Int64
  let audioSha256: String
  var lastAccessedEpochMs: Int64
}

/// Local 100MB AES-256-GCM encrypted audio LRU cache for zero-cost replay (SDD v2.6 Section 7.1 & 10.3).
/// Configures .completeUntilFirstUserAuthentication and excludes cache directory from iCloud backup.
public actor EncryptedAudioCacheStore {
  private static let cacheKeyAccount = "audio.cache.dek.v1"

  private let cacheDirectory: URL
  private let keychain: any KeychainStoring
  private let postStore: any EncryptedPostStoring
  private let maxCacheBytes: Int64
  private let retentionDays: Int
  private var entries: [String: CachedSegmentEntry] = [:]

  public init(
    cacheDirectory: URL,
    keychain: any KeychainStoring,
    postStore: any EncryptedPostStoring,
    maxCacheBytes: Int64 = 104_857_600,
    retentionDays: Int = 30
  ) throws(StorageSecurityError) {
    self.cacheDirectory = cacheDirectory
    self.keychain = keychain
    self.postStore = postStore
    self.maxCacheBytes = min(104_857_600, max(1, maxCacheBytes))
    self.retentionDays = max(1, retentionDays)
    try Self.prepareProtectedCacheDirectory(cacheDirectory)
  }

  private static func prepareProtectedCacheDirectory(_ url: URL) throws(StorageSecurityError) {
    let fileManager = FileManager.default
    do {
      try fileManager.createDirectory(
        at: url,
        withIntermediateDirectories: true,
        attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
      )
      var mutableUrl = url
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try mutableUrl.setResourceValues(values)
    } catch {
      throw .ioFailure(reason: "Failed to configure encrypted audio cache directory")
    }
  }

  public func storeVerifiedSegment(
    segmentId: String,
    postId: String,
    data: Data,
    audioSha256: String,
    nowEpochMs: Int64
  ) async throws {
    let normalizedSha = audioSha256.lowercased()
    let actualSha = Self.sha256Hex(data)
    guard !data.isEmpty, actualSha == normalizedSha else {
      throw AudioEngineError.integrityViolation(postId: postId, unitId: segmentId)
    }

    let key = try await obtainOrCreateCacheKey()
    let aad = Data("\(segmentId)|\(postId)|\(normalizedSha)".utf8)
    let sealed = try AES.GCM.seal(data, using: key, authenticating: aad)
    guard let combined = sealed.combined else {
      throw StorageSecurityError.ioFailure(reason: "Failed to seal audio segment")
    }

    let fileUrl = segmentFileUrl(segmentId: segmentId)
    try combined.write(
      to: fileUrl, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])

    let byteSize = Int64(data.count)
    entries[segmentId] = CachedSegmentEntry(
      segmentId: segmentId,
      postId: postId,
      fileUrl: fileUrl,
      byteSize: byteSize,
      audioSha256: normalizedSha,
      lastAccessedEpochMs: nowEpochMs
    )
    let record = AudioSegmentRecord(
      segmentId: segmentId,
      postId: postId,
      byteSize: byteSize,
      audioSha256: normalizedSha,
      isComplete: true,
      lastAccessedEpochMs: nowEpochMs
    )
    try await postStore.recordAudioSegment(record)
    try await enforceLruBudget(nowEpochMs: nowEpochMs)
  }

  public func loadVerifiedSegment(
    segmentId: String,
    postId: String,
    expectedSha256: String,
    nowEpochMs: Int64
  ) async throws -> Data? {
    guard var entry = entries[segmentId],
      FileManager.default.fileExists(atPath: entry.fileUrl.path)
    else {
      return nil
    }
    let normalizedExpected = expectedSha256.lowercased()
    guard entry.audioSha256 == normalizedExpected, entry.postId == postId else {
      removeEntryAndFile(segmentId: segmentId)
      throw AudioEngineError.integrityViolation(postId: postId, unitId: segmentId)
    }
    guard let keyRaw = try await keychain.loadSecret(accountKey: Self.cacheKeyAccount) else {
      return nil
    }
    do {
      let encrypted = try Data(contentsOf: entry.fileUrl)
      let box = try AES.GCM.SealedBox(combined: encrypted)
      let aad = Data("\(segmentId)|\(postId)|\(normalizedExpected)".utf8)
      let plaintext = try AES.GCM.open(box, using: SymmetricKey(data: keyRaw), authenticating: aad)
      guard Self.sha256Hex(plaintext) == normalizedExpected else {
        removeEntryAndFile(segmentId: segmentId)
        throw AudioEngineError.integrityViolation(postId: postId, unitId: segmentId)
      }
      entry.lastAccessedEpochMs = nowEpochMs
      entries[segmentId] = entry
      let updated = AudioSegmentRecord(
        segmentId: segmentId,
        postId: postId,
        byteSize: entry.byteSize,
        audioSha256: normalizedExpected,
        isComplete: true,
        lastAccessedEpochMs: nowEpochMs
      )
      try await postStore.recordAudioSegment(updated)
      return plaintext
    } catch let err as AudioEngineError {
      throw err
    } catch {
      removeEntryAndFile(segmentId: segmentId)
      throw AudioEngineError.integrityViolation(postId: postId, unitId: segmentId)
    }
  }

  public func shredIncompleteFragments() {
    let fileManager = FileManager.default
    guard
      let items = try? fileManager.contentsOfDirectory(
        at: cacheDirectory, includingPropertiesForKeys: nil)
    else {
      return
    }
    for item in items where item.lastPathComponent.hasSuffix(".tmp") {
      try? fileManager.removeItem(at: item)
    }
  }

  public func shredAllSegments() async throws {
    try await keychain.deleteSecret(accountKey: Self.cacheKeyAccount)
    for id in Array(entries.keys) {
      removeEntryAndFile(segmentId: id)
    }
    shredIncompleteFragments()
  }

  public func totalCachedBytes() -> Int64 {
    entries.values.reduce(0) { $0 + $1.byteSize }
  }

  public func hasCompletedSegments(forPostId postId: String) -> Bool {
    entries.values.contains { entry in
      entry.postId == postId && FileManager.default.fileExists(atPath: entry.fileUrl.path)
    }
  }

  private func enforceLruBudget(nowEpochMs: Int64) async throws {
    shredIncompleteFragments()
    let sorted = entries.values.sorted { $0.lastAccessedEpochMs < $1.lastAccessedEpochMs }
    var runningBytes = sorted.reduce(Int64(0)) { $0 + $1.byteSize }
    for entry in sorted where runningBytes > maxCacheBytes {
      removeEntryAndFile(segmentId: entry.segmentId)
      runningBytes -= entry.byteSize
    }
    try await postStore.enforceStoragePolicy(
      maxAudioBytes: maxCacheBytes,
      retentionDays: retentionDays,
      nowEpochMs: nowEpochMs
    )
  }

  private func removeEntryAndFile(segmentId: String) {
    if let removed = entries.removeValue(forKey: segmentId) {
      try? FileManager.default.removeItem(at: removed.fileUrl)
    }
  }

  private func obtainOrCreateCacheKey() async throws(StorageSecurityError) -> SymmetricKey {
    if let existing = try await keychain.loadSecret(accountKey: Self.cacheKeyAccount) {
      return SymmetricKey(data: existing)
    }
    let key = SymmetricKey(size: .bits256)
    let raw = key.withUnsafeBytes { Data($0) }
    try await keychain.saveSecret(raw, accountKey: Self.cacheKeyAccount)
    return key
  }

  private func segmentFileUrl(segmentId: String) -> URL {
    let safe = Data(segmentId.utf8).base64EncodedString()
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
    return cacheDirectory.appendingPathComponent("aud_\(safe).enc")
  }

  private static func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }
}
