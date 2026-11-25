import CryptoKit
import Foundation
import SharedKit

/// Local 100MB AES-256-GCM encrypted audio LRU cache for zero-cost replay (SDD v2.6 Section 7.1 & 10.3).
/// Configures .completeUntilFirstUserAuthentication and excludes cache directory from iCloud backup.
///
/// The directory is its own index, so the cache survives restarts: file names carry a one-way post
/// tag, sizes come from the files and LRU times from their modification dates (touched on hits).
/// Integrity never relies on the index: AES-GCM binds each file to its segment, post and audio
/// hash (AAD), and the plaintext's SHA-256 is checked again before it is returned for decoding.
public actor EncryptedAudioCacheStore {
  private static let cacheKeyAccount = "audio.cache.dek.v1"
  private typealias Naming = AudioCacheFileNaming
  /// AES-GCM `combined` layout: 12-byte nonce + ciphertext + 16-byte tag.
  private static let sealOverheadBytes: Int64 = 28

  private let cacheDirectory: URL
  private let keychain: any KeychainStoring
  private let postStore: any EncryptedPostStoring
  private let maxCacheBytes: Int64
  private let retentionDays: Int
  private var entries: [String: AudioCacheEntry] = [:]
  private var isIndexLoaded = false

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
    loadIndexIfNeeded()
    let normalizedSha = audioSha256.lowercased()
    let actualSha = Naming.sha256Hex(data)
    guard !data.isEmpty, actualSha == normalizedSha else {
      throw AudioEngineError.integrityViolation(postId: postId, unitId: segmentId)
    }

    let key = try await obtainOrCreateCacheKey()
    let storageKey = Naming.entryKey(
      postId: postId, segmentId: segmentId, audioSha256: normalizedSha)
    let aad = Self.additionalData(segmentId: segmentId, postId: postId, audioSha256: normalizedSha)
    let sealed = try AES.GCM.seal(data, using: key, authenticating: aad)
    guard let combined = sealed.combined else {
      throw StorageSecurityError.ioFailure(reason: "Failed to seal audio segment")
    }

    let fileUrl = segmentFileUrl(postId: postId, cacheKey: storageKey)
    try combined.write(
      to: fileUrl, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    Naming.touch(fileUrl, epochMs: nowEpochMs)

    let byteSize = Int64(data.count)
    entries[fileUrl.lastPathComponent] = AudioCacheEntry(
      fileUrl: fileUrl, postTag: Naming.postTag(postId), byteSize: byteSize,
      lastAccessedEpochMs: nowEpochMs)
    try await recordAccess(
      storageKey: storageKey, postId: postId, byteSize: byteSize, audioSha256: normalizedSha,
      nowEpochMs: nowEpochMs)
    try await enforceLruBudget(nowEpochMs: nowEpochMs)
  }

  public func loadVerifiedSegment(
    segmentId: String,
    postId: String,
    expectedSha256: String,
    nowEpochMs: Int64
  ) async throws -> Data? {
    loadIndexIfNeeded()
    let normalizedExpected = expectedSha256.lowercased()
    let storageKey = Naming.entryKey(
      postId: postId, segmentId: segmentId, audioSha256: normalizedExpected)
    let fileName = segmentFileUrl(postId: postId, cacheKey: storageKey).lastPathComponent
    guard var entry = entries[fileName],
      FileManager.default.fileExists(atPath: entry.fileUrl.path)
    else {
      entries[fileName] = nil
      return nil
    }
    guard let keyRaw = try await keychain.loadSecret(accountKey: Self.cacheKeyAccount) else {
      return nil
    }
    do {
      let encrypted = try Data(contentsOf: entry.fileUrl)
      let box = try AES.GCM.SealedBox(combined: encrypted)
      let aad = Self.additionalData(
        segmentId: segmentId, postId: postId, audioSha256: normalizedExpected)
      // A file swapped in from another segment, post or audio version fails authentication here.
      let plaintext = try AES.GCM.open(box, using: SymmetricKey(data: keyRaw), authenticating: aad)
      guard Naming.sha256Hex(plaintext) == normalizedExpected else {
        removeEntryAndFile(fileName: fileName)
        throw AudioEngineError.integrityViolation(postId: postId, unitId: segmentId)
      }
      entry.lastAccessedEpochMs = nowEpochMs
      entries[fileName] = entry
      Naming.touch(entry.fileUrl, epochMs: nowEpochMs)
      try await recordAccess(
        storageKey: storageKey, postId: postId, byteSize: entry.byteSize,
        audioSha256: normalizedExpected, nowEpochMs: nowEpochMs)
      return plaintext
    } catch let err as AudioEngineError {
      throw err
    } catch {
      removeEntryAndFile(fileName: fileName)
      throw AudioEngineError.integrityViolation(postId: postId, unitId: segmentId)
    }
  }

  public func shredIncompleteFragments() {
    for item in directoryItems() where item.lastPathComponent.hasSuffix(".tmp") {
      try? FileManager.default.removeItem(at: item)
    }
  }

  /// Removes every segment on disk, including files written by an earlier launch.
  public func shredAllSegments() async throws {
    try await keychain.deleteSecret(accountKey: Self.cacheKeyAccount)
    for item in directoryItems() where Naming.isSegmentFile(item.lastPathComponent) {
      try? FileManager.default.removeItem(at: item)
    }
    entries.removeAll()
    isIndexLoaded = true
    shredIncompleteFragments()
  }

  public func totalCachedBytes() -> Int64 {
    loadIndexIfNeeded()
    return entries.values.reduce(0) { $0 + $1.byteSize }
  }

  public func hasCompletedSegments(forPostId postId: String) -> Bool {
    loadIndexIfNeeded()
    let tag = Naming.postTag(postId)
    return entries.values.contains { entry in
      entry.postTag == tag && FileManager.default.fileExists(atPath: entry.fileUrl.path)
    }
  }

  // MARK: - Index

  /// Rebuilds the mirror from the directory once per launch. Segment files from the old naming
  /// scheme (no post tag) cannot be attributed or found again, so they are removed.
  private func loadIndexIfNeeded() {
    guard !isIndexLoaded else { return }
    isIndexLoaded = true
    let keys: [URLResourceKey] = [.fileSizeKey, .contentModificationDateKey]
    for item in directoryItems(keys: keys) {
      let name = item.lastPathComponent
      guard Naming.isSegmentFile(name) else { continue }
      guard let postTag = Naming.postTag(fromFileName: name),
        let values = try? item.resourceValues(forKeys: Set(keys)),
        let fileSize = values.fileSize
      else {
        try? FileManager.default.removeItem(at: item)
        continue
      }
      let modifiedMs = Int64((values.contentModificationDate?.timeIntervalSince1970 ?? 0) * 1_000)
      entries[name] = AudioCacheEntry(
        fileUrl: item, postTag: postTag,
        byteSize: max(0, Int64(fileSize) - Self.sealOverheadBytes),
        lastAccessedEpochMs: modifiedMs)
    }
  }

  private func directoryItems(keys: [URLResourceKey]? = nil) -> [URL] {
    (try? FileManager.default.contentsOfDirectory(
      at: cacheDirectory, includingPropertiesForKeys: keys)) ?? []
  }

  private func enforceLruBudget(nowEpochMs: Int64) async throws {
    shredIncompleteFragments()
    let sorted = entries.sorted { $0.value.lastAccessedEpochMs < $1.value.lastAccessedEpochMs }
    var runningBytes = sorted.reduce(Int64(0)) { $0 + $1.value.byteSize }
    for (fileName, entry) in sorted where runningBytes > maxCacheBytes {
      removeEntryAndFile(fileName: fileName)
      runningBytes -= entry.byteSize
    }
    try await postStore.enforceStoragePolicy(
      maxAudioBytes: maxCacheBytes,
      retentionDays: retentionDays,
      nowEpochMs: nowEpochMs
    )
  }

  private func recordAccess(
    storageKey: String, postId: String, byteSize: Int64, audioSha256: String, nowEpochMs: Int64
  ) async throws {
    try await postStore.recordAudioSegment(
      AudioSegmentRecord(
        segmentId: storageKey, postId: postId, byteSize: byteSize, audioSha256: audioSha256,
        isComplete: true, lastAccessedEpochMs: nowEpochMs))
  }

  private func removeEntryAndFile(fileName: String) {
    if let removed = entries.removeValue(forKey: fileName) {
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

  // MARK: - Naming

  private static func additionalData(segmentId: String, postId: String, audioSha256: String)
    -> Data
  {
    Data("\(segmentId)|\(postId)|\(audioSha256)".utf8)
  }

  private func segmentFileUrl(postId: String, cacheKey: String) -> URL {
    cacheDirectory.appendingPathComponent(Naming.fileName(postId: postId, cacheKey: cacheKey))
  }
}
