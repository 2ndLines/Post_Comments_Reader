import Foundation
import SharedKit

struct StorageUsageSnapshot: Sendable, Equatable {
  let audioCacheBytes: Int64
  let totalLocalBytes: Int64

  var audioCacheMb: Double { Double(max(0, audioCacheBytes)) / 1_048_576.0 }
  var totalLocalMb: Double { Double(max(0, totalLocalBytes)) / 1_048_576.0 }
}

/// Computes actual sandbox storage consumption and executes real cache/local-data purges.
actor LocalStorageAccounting {
  private let baseDirectory: URL
  private let audioCacheDirectory: URL
  private let audioCache: EncryptedAudioCacheStore?
  private let postStore: any EncryptedPostStoring

  init(
    baseDirectory: URL,
    audioCache: EncryptedAudioCacheStore?,
    postStore: any EncryptedPostStoring
  ) {
    self.baseDirectory = baseDirectory
    self.audioCacheDirectory = baseDirectory.appendingPathComponent(
      "audio_cache", isDirectory: true)
    self.audioCache = audioCache
    self.postStore = postStore
  }

  func measureUsage() async -> StorageUsageSnapshot {
    let audioDiskBytes = Self.directorySizeBytes(at: audioCacheDirectory)
    let audioTrackedBytes = await audioCache?.totalCachedBytes() ?? 0
    let audioBytes = max(audioDiskBytes, audioTrackedBytes)
    let totalBytes = max(audioBytes, Self.directorySizeBytes(at: baseDirectory))
    return StorageUsageSnapshot(audioCacheBytes: audioBytes, totalLocalBytes: totalBytes)
  }

  func clearAudioCache() async -> StorageUsageSnapshot {
    try? await audioCache?.shredAllSegments()
    Self.removeContents(of: audioCacheDirectory)
    return await measureUsage()
  }

  func clearLocalData() async -> StorageUsageSnapshot {
    try? await audioCache?.shredAllSegments()
    Self.removeContents(of: audioCacheDirectory)
    try? await postStore.performCryptoShredding(scope: .allLocalUserData)
    Self.removeContents(of: baseDirectory.appendingPathComponent("posts", isDirectory: true))
    return await measureUsage()
  }

  private static func directorySizeBytes(at url: URL) -> Int64 {
    let fileManager = FileManager.default
    guard
      let enumerator = fileManager.enumerator(
        at: url,
        includingPropertiesForKeys: [.isRegularFileKey, .fileSizeKey],
        options: [.skipsHiddenFiles]
      )
    else {
      return 0
    }
    var total: Int64 = 0
    for case let itemURL as URL in enumerator {
      guard
        let values = try? itemURL.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey]),
        values.isRegularFile == true,
        let size = values.fileSize
      else { continue }
      total += Int64(size)
    }
    return total
  }

  private static func removeContents(of directory: URL) {
    let fileManager = FileManager.default
    guard
      let items = try? fileManager.contentsOfDirectory(
        at: directory, includingPropertiesForKeys: nil)
    else { return }
    for item in items {
      try? fileManager.removeItem(at: item)
    }
  }
}
