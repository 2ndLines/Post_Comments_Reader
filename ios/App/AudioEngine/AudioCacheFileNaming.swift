import CryptoKit
import Foundation

/// File naming for the encrypted audio cache: `aud_<post tag>_<segment hash>.enc`. Both parts are
/// one-way hashes, so file names reveal neither post ids nor segment ids, yet a post's segments
/// can be recognised (and the cache index rebuilt) from the directory alone.
enum AudioCacheFileNaming {
  static let prefix = "aud_"
  static let suffix = ".enc"
  private static let postTagLength = 16
  private static let segmentHashLength = 32

  static func entryKey(postId: String, segmentId: String, audioSha256: String) -> String {
    "\(postId)|\(segmentId)|\(audioSha256.prefix(16))"
  }

  static func fileName(postId: String, cacheKey: String) -> String {
    let segmentHash = sha256Hex(Data(cacheKey.utf8)).prefix(segmentHashLength)
    return "\(prefix)\(postTag(postId))_\(segmentHash)\(suffix)"
  }

  static func postTag(_ postId: String) -> String {
    String(sha256Hex(Data("post|\(postId)".utf8)).prefix(postTagLength))
  }

  static func isSegmentFile(_ name: String) -> Bool {
    name.hasPrefix(prefix) && name.hasSuffix(suffix)
  }

  /// The post tag of a current-scheme file name; `nil` for files from the old scheme.
  static func postTag(fromFileName name: String) -> String? {
    let stem = name.dropFirst(prefix.count).dropLast(suffix.count)
    let parts = stem.split(separator: "_")
    guard parts.count == 2, parts[0].count == postTagLength, parts[1].count == segmentHashLength
    else { return nil }
    return String(parts[0])
  }

  /// Persists a segment's LRU time in the file itself so it survives restarts.
  static func touch(_ url: URL, epochMs: Int64) {
    let date = Date(timeIntervalSince1970: TimeInterval(epochMs) / 1_000)
    try? FileManager.default.setAttributes([.modificationDate: date], ofItemAtPath: url.path)
  }

  static func sha256Hex(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }
}

/// The cache index's in-memory mirror of one segment file.
struct AudioCacheEntry: Sendable {
  let fileUrl: URL
  /// One-way tag of the owning post (never the post id itself), recoverable from the file name.
  let postTag: String
  let byteSize: Int64
  var lastAccessedEpochMs: Int64
}
