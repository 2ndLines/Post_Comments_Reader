import Foundation

public enum PlaybackSessionState: Sendable, Equatable {
  case idle
  case buffering(postId: String)
  case playingCloudPrimary(postId: String, chapterId: String, elapsedMs: Int)
  case playingCloudHedgedSecondary(postId: String, chapterId: String, elapsedMs: Int)
  case playingLocalOfflineFallback(postId: String, reason: OfflineFallbackReason)
  case paused(postId: String, chapterId: String, elapsedMs: Int)
  case haltedIntegrityViolation(postId: String, unitId: String)
}

public enum OfflineFallbackReason: String, Sendable, Equatable {
  case clientNetworkDisconnected = "CLIENT_NETWORK_DISCONNECTED"
  case serverAllRoutesUnavailable = "SERVER_ALL_ROUTES_UNAVAILABLE"
  case midPostQuotaExhaustedHandover = "MID_POST_QUOTA_EXHAUSTED_HANDOVER"
}

public enum WipeScope: Sendable, Equatable {
  case singlePlatformCredential(domain: String)
  case allLocalUserData
}

public enum StorageSecurityError: Error, Sendable, Equatable {
  case encryptionKeyUnavailable
  case envelopeTamperedOrInvalid
  case sha256IntegrityMismatch(expected: String, actual: String)
  case keychainOperationFailed(status: Int32)
  case ioFailure(reason: String)
}

public struct DirectorPreferences: Codable, Sendable, Equatable {
  public let mode: DirectorMode
  public let densityTier: DensityTier
  public let isOpMustRead: Bool
  public let isPitfallBoostEnabled: Bool
  public let shouldFilterLowInfo: Bool

  public init(
    mode: DirectorMode = .roundtable,
    densityTier: DensityTier = .standard,
    isOpMustRead: Bool = true,
    isPitfallBoostEnabled: Bool = true,
    shouldFilterLowInfo: Bool = true
  ) {
    self.mode = mode
    self.densityTier = densityTier
    self.isOpMustRead = isOpMustRead
    self.isPitfallBoostEnabled = isPitfallBoostEnabled
    self.shouldFilterLowInfo = shouldFilterLowInfo
  }
}

public struct AudioSegmentRecord: Codable, Sendable, Equatable {
  public let segmentId: String
  public let postId: String
  public let byteSize: Int64
  public let audioSha256: String
  public let isComplete: Bool
  public var lastAccessedEpochMs: Int64

  public init(
    segmentId: String,
    postId: String,
    byteSize: Int64,
    audioSha256: String,
    isComplete: Bool,
    lastAccessedEpochMs: Int64
  ) {
    self.segmentId = segmentId
    self.postId = postId
    self.byteSize = byteSize
    self.audioSha256 = audioSha256
    self.isComplete = isComplete
    self.lastAccessedEpochMs = lastAccessedEpochMs
  }
}

public protocol KeychainStoring: Sendable {
  func saveSecret(_ data: Data, accountKey: String) async throws(StorageSecurityError)
  func loadSecret(accountKey: String) async throws(StorageSecurityError) -> Data?
  func deleteSecret(accountKey: String) async throws(StorageSecurityError)
  func wipeAllSecrets() async throws(StorageSecurityError)
}

public protocol EncryptedPostStoring: Sendable {
  func savePost(_ post: CanonicalPost, nowEpochMs: Int64) async throws(StorageSecurityError)
  func loadPost(postId: String) async throws(StorageSecurityError) -> CanonicalPost?
  func verifyUnitSha256(postId: String, unitId: String, expectedSha256: String)
    async throws(StorageSecurityError) -> Bool
  func recordAudioSegment(_ segment: AudioSegmentRecord) async throws(StorageSecurityError)
  func enforceStoragePolicy(maxAudioBytes: Int64, retentionDays: Int, nowEpochMs: Int64)
    async throws(StorageSecurityError)
  func performCryptoShredding(scope: WipeScope) async throws(StorageSecurityError)
}

public protocol IngestionCoordinating: Sendable {
  func consumeInboxEnvelopes() async throws -> [CanonicalPost]
  func handleDidEnterBackground() async
}

public protocol PlaybackControlling: Sendable {
  func currentState() async -> PlaybackSessionState
  func startPlayback(postId: String, preferences: DirectorPreferences) async throws
  func pausePlayback() async
  func handleRemoteNextChapter() async
  func handleRemotePreviousOrRewind(prevGuardSec: Double, rewindStepSec: Double) async
  func addBookmarkAtCurrentPosition(nowEpochMs: Int64) async throws
  func setLockScreenPrivacyEnabled(_ isEnabled: Bool) async
}
