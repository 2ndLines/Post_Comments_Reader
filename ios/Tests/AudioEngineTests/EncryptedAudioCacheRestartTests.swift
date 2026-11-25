import CryptoKit
import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

/// The audio cache must survive an app restart: a new store over the same directory finds earlier
/// segments, counts them against the budget, attributes them to their post, and can shred them.
struct EncryptedAudioCacheRestartTests {
  private struct Context {
    let root: URL
    let cacheDir: URL
    let keychain: InMemoryKeychainVault

    func makeStore(maxCacheBytes: Int64 = 104_857_600) throws -> EncryptedAudioCacheStore {
      let postStore = try EncryptedPostStore(rootDirectory: root, keychain: keychain)
      return try EncryptedAudioCacheStore(
        cacheDirectory: cacheDir, keychain: keychain, postStore: postStore,
        maxCacheBytes: maxCacheBytes)
    }
  }

  private static func makeContext() -> Context {
    let root = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_cache_restart_\(UUID().uuidString)")
    return Context(
      root: root, cacheDir: root.appendingPathComponent("audio_cache"),
      keychain: InMemoryKeychainVault())
  }

  private static func sha(_ data: Data) -> String {
    SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
  }

  @Test
  func segmentsStoredBeforeARestartAreFoundAfterIt() async throws {
    let context = Self.makeContext()
    defer { try? FileManager.default.removeItem(at: context.root) }
    let payload = Data(repeating: 0x5A, count: 64)
    let first = try context.makeStore()
    try await first.storeVerifiedSegment(
      segmentId: "utt_1", postId: "post_r", data: payload, audioSha256: Self.sha(payload),
      nowEpochMs: 1_000)

    let relaunched = try context.makeStore()
    #expect(await relaunched.hasCompletedSegments(forPostId: "post_r"))
    #expect(await !relaunched.hasCompletedSegments(forPostId: "post_other"))
    #expect(await relaunched.totalCachedBytes() == 64)
    let hit = try await relaunched.loadVerifiedSegment(
      segmentId: "utt_1", postId: "post_r", expectedSha256: Self.sha(payload), nowEpochMs: 2_000)
    #expect(hit == payload)
  }

  @Test
  func lruOrderSurvivesARestart() async throws {
    let context = Self.makeContext()
    defer { try? FileManager.default.removeItem(at: context.root) }
    let old = Data(repeating: 0x01, count: 60)
    let recent = Data(repeating: 0x02, count: 60)
    let first = try context.makeStore(maxCacheBytes: 150)
    try await first.storeVerifiedSegment(
      segmentId: "old", postId: "p", data: old, audioSha256: Self.sha(old), nowEpochMs: 1_000)
    try await first.storeVerifiedSegment(
      segmentId: "recent", postId: "p", data: recent, audioSha256: Self.sha(recent),
      nowEpochMs: 2_000)

    // After the restart a third segment overflows the budget: the oldest one must go.
    let relaunched = try context.makeStore(maxCacheBytes: 150)
    let next = Data(repeating: 0x03, count: 60)
    try await relaunched.storeVerifiedSegment(
      segmentId: "next", postId: "p", data: next, audioSha256: Self.sha(next), nowEpochMs: 3_000)
    #expect(
      try await relaunched.loadVerifiedSegment(
        segmentId: "old", postId: "p", expectedSha256: Self.sha(old), nowEpochMs: 4_000) == nil)
    #expect(
      try await relaunched.loadVerifiedSegment(
        segmentId: "recent", postId: "p", expectedSha256: Self.sha(recent), nowEpochMs: 4_000)
        == recent)
    #expect(await relaunched.totalCachedBytes() == 120)
  }

  @Test
  func shreddingRemovesSegmentsFromEarlierLaunchesAndLegacyFiles() async throws {
    let context = Self.makeContext()
    defer { try? FileManager.default.removeItem(at: context.root) }
    let payload = Data(repeating: 0x7F, count: 32)
    let first = try context.makeStore()
    try await first.storeVerifiedSegment(
      segmentId: "utt_1", postId: "post_r", data: payload, audioSha256: Self.sha(payload),
      nowEpochMs: 1_000)
    // A file in the previous naming scheme (no post tag) cannot be attributed: it is dropped.
    let legacy = context.cacheDir.appendingPathComponent(
      "aud_0123456789abcdef0123456789abcdef.enc")
    try Data(repeating: 0, count: 40).write(to: legacy)

    let relaunched = try context.makeStore()
    #expect(await relaunched.totalCachedBytes() == 32)
    #expect(!FileManager.default.fileExists(atPath: legacy.path))
    try await relaunched.shredAllSegments()
    let remaining = try FileManager.default.contentsOfDirectory(atPath: context.cacheDir.path)
    #expect(remaining.filter { $0.hasPrefix("aud_") }.isEmpty)
    #expect(await relaunched.totalCachedBytes() == 0)
  }

  @Test
  func fileNamesRevealNeitherPostNorSegmentIds() async throws {
    let context = Self.makeContext()
    defer { try? FileManager.default.removeItem(at: context.root) }
    let payload = Data(repeating: 0x11, count: 16)
    let store = try context.makeStore()
    try await store.storeVerifiedSegment(
      segmentId: "utt_secret", postId: "post_secret", data: payload,
      audioSha256: Self.sha(payload), nowEpochMs: 1_000)
    let names = try FileManager.default.contentsOfDirectory(atPath: context.cacheDir.path)
    #expect(!names.isEmpty)
    #expect(names.allSatisfy { !$0.contains("secret") })
  }
}
