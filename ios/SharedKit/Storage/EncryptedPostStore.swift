import CryptoKit
import Foundation

private struct IndexedPostEntry: Sendable {
  let post: CanonicalPost
  let isBookmarked: Bool
  let lastPlayedEpochMs: Int64
}

/// Main-App-only AES-256-GCM encrypted persistence and storage quota governor (SDD v2.6 Section 7.1).
/// Configures .completeUntilFirstUserAuthentication for lock-screen blind-listening continuity
/// and excludes local media caches from iCloud backup.
public actor EncryptedPostStore: EncryptedPostStoring {
  private static let rootKeyAccount = "db.root.dek.v1"

  private let rootDirectory: URL
  private let keychain: any KeychainStoring
  private var postsIndex: [String: IndexedPostEntry] = [:]
  private var audioSegments: [String: AudioSegmentRecord] = [:]

  public init(rootDirectory: URL, keychain: any KeychainStoring) throws(StorageSecurityError) {
    self.rootDirectory = rootDirectory
    self.keychain = keychain
    try Self.prepareProtectedDirectory(rootDirectory)
  }

  private static func prepareProtectedDirectory(_ url: URL) throws(StorageSecurityError) {
    let fileManager = FileManager.default
    do {
      try fileManager.createDirectory(
        at: url,
        withIntermediateDirectories: true,
        attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
      )
      var mutableUrl = url
      var resourceValues = URLResourceValues()
      resourceValues.isExcludedFromBackup = true
      try mutableUrl.setResourceValues(resourceValues)
    } catch {
      throw .ioFailure(reason: "Failed to configure protected cache directory")
    }
  }

  private func obtainOrCreateRootKey() async throws(StorageSecurityError) -> SymmetricKey {
    if let existing = try await keychain.loadSecret(accountKey: Self.rootKeyAccount) {
      return SymmetricKey(data: existing)
    }
    let generated = SymmetricKey(size: .bits256)
    let raw = generated.withUnsafeBytes { Data($0) }
    try await keychain.saveSecret(raw, accountKey: Self.rootKeyAccount)
    return generated
  }

  private func postFileURL(postId: String) -> URL {
    let safeName = Data(postId.utf8).base64EncodedString()
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
    return rootDirectory.appendingPathComponent("post_\(safeName).enc")
  }

  public func savePost(_ post: CanonicalPost, nowEpochMs: Int64) async throws(StorageSecurityError)
  {
    let key = try await obtainOrCreateRootKey()
    do {
      let encoded = try JSONEncoder().encode(post)
      let sealed = try AES.GCM.seal(encoded, using: key)
      guard let combined = sealed.combined else {
        throw StorageSecurityError.ioFailure(reason: "AES-GCM combined output nil")
      }
      try combined.write(to: postFileURL(postId: post.postId), options: .atomic)
      postsIndex[post.postId] = IndexedPostEntry(
        post: post,
        isBookmarked: false,
        lastPlayedEpochMs: nowEpochMs
      )
    } catch let secErr as StorageSecurityError {
      throw secErr
    } catch {
      throw .ioFailure(reason: error.localizedDescription)
    }
  }

  public func loadPost(postId: String) async throws(StorageSecurityError) -> CanonicalPost? {
    guard let keyRaw = try await keychain.loadSecret(accountKey: Self.rootKeyAccount) else {
      throw .encryptionKeyUnavailable
    }
    let fileUrl = postFileURL(postId: postId)
    guard FileManager.default.fileExists(atPath: fileUrl.path) else {
      return nil
    }
    do {
      let raw = try Data(contentsOf: fileUrl)
      let box = try AES.GCM.SealedBox(combined: raw)
      let opened = try AES.GCM.open(box, using: SymmetricKey(data: keyRaw))
      return try JSONDecoder().decode(CanonicalPost.self, from: opened)
    } catch {
      throw .encryptionKeyUnavailable
    }
  }

  public func verifyUnitSha256(
    postId: String,
    unitId: String,
    expectedSha256: String
  ) async throws(StorageSecurityError) -> Bool {
    guard let post = try await loadPost(postId: postId),
      let unit = post.units.first(where: { $0.unitId == unitId })
    else {
      return false
    }
    return unit.textSha256 == expectedSha256
  }

  public func recordAudioSegment(_ segment: AudioSegmentRecord) async throws(StorageSecurityError) {
    audioSegments[segment.segmentId] = segment
  }

  public func totalCompleteAudioBytes() -> Int64 {
    audioSegments.values.filter(\.isComplete).reduce(0) { $0 + $1.byteSize }
  }

  public func enforceStoragePolicy(
    maxAudioBytes: Int64,
    retentionDays: Int,
    nowEpochMs: Int64
  ) async throws(StorageSecurityError) {
    // 1. Shred incomplete aborted fragments immediately
    audioSegments = audioSegments.filter { $0.value.isComplete }

    // 2. Enforce 100 MB LRU cap on completed encrypted audio segments
    let sortedByLru = audioSegments.values.sorted {
      $0.lastAccessedEpochMs < $1.lastAccessedEpochMs
    }
    var runningTotal = sortedByLru.reduce(Int64(0)) { $0 + $1.byteSize }
    for seg in sortedByLru where runningTotal > maxAudioBytes {
      audioSegments.removeValue(forKey: seg.segmentId)
      runningTotal -= seg.byteSize
    }

    // 3. Prune unbookmarked snapshots older than retentionDays
    let cutoffMs = nowEpochMs - Int64(retentionDays) * 86_400_000
    for (postId, entry) in postsIndex
    where !entry.isBookmarked && entry.lastPlayedEpochMs < cutoffMs {
      try? FileManager.default.removeItem(at: postFileURL(postId: postId))
      postsIndex.removeValue(forKey: postId)
    }
  }

  public func performCryptoShredding(scope: WipeScope) async throws(StorageSecurityError) {
    switch scope {
    case .singlePlatformCredential(let domain):
      try await keychain.deleteSecret(accountKey: "cookie.\(domain)")
    case .allLocalUserData:
      try await keychain.wipeAllSecrets()
      postsIndex.removeAll()
      audioSegments.removeAll()
      let fileManager = FileManager.default
      if let items = try? fileManager.contentsOfDirectory(
        at: rootDirectory,
        includingPropertiesForKeys: nil
      ) {
        for item in items {
          try? fileManager.removeItem(at: item)
        }
      }
    }
  }
}
