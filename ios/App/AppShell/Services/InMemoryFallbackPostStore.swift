import Foundation
import SharedKit

actor InMemoryFallbackPostStore: EncryptedPostStoring {
  private var posts: [String: CanonicalPost] = [:]

  func savePost(_ post: CanonicalPost, nowEpochMs: Int64) async throws(StorageSecurityError) {
    posts[post.postId] = post
  }

  func loadPost(postId: String) async throws(StorageSecurityError) -> CanonicalPost? {
    posts[postId]
  }

  func verifyUnitSha256(postId: String, unitId: String, expectedSha256: String)
    async throws(StorageSecurityError) -> Bool
  {
    posts[postId]?.units.first(where: { $0.unitId == unitId })?.textSha256 == expectedSha256
  }

  func recordAudioSegment(_ segment: AudioSegmentRecord) async throws(StorageSecurityError) {}

  func enforceStoragePolicy(maxAudioBytes: Int64, retentionDays: Int, nowEpochMs: Int64)
    async throws(StorageSecurityError)
  {}

  func performCryptoShredding(scope: WipeScope) async throws(StorageSecurityError) {
    if case .allLocalUserData = scope { posts.removeAll() }
  }
}
