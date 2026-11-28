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

public enum TranscriptSpeakerRole: String, Codable, Sendable, Equatable {
  case postBody = "POST_BODY"
  case host = "HOST"
  case commenter = "COMMENTER"
  case reply = "REPLY"
  case imageOnly = "IMAGE_ONLY"
}

public struct PlaybackTranscriptEntry: Sendable, Equatable, Identifiable {
  public let id: Int
  public let unitId: String?
  public let speaker: String
  public let text: String
  public let sourceText: String
  public let role: TranscriptSpeakerRole
  public let startMs: Int
  public let durationMs: Int
  /// False while the line's audio has not been synthesized yet; `startMs` is then meaningless.
  public let isAudioReady: Bool
  /// Ready audio that is on the track being played, so `startMs` locates it. A ready line off the
  /// track (before a jump target) plays by moving the track to it, with no new synthesis.
  public let isOnTrack: Bool

  public init(
    id: Int,
    unitId: String? = nil,
    speaker: String,
    text: String,
    sourceText: String = "",
    role: TranscriptSpeakerRole,
    startMs: Int,
    durationMs: Int = 0,
    isAudioReady: Bool = true,
    isOnTrack: Bool? = nil
  ) {
    self.id = id
    self.unitId = unitId
    self.speaker = speaker
    self.text = text
    self.sourceText = sourceText
    self.role = role
    self.startMs = max(0, startMs)
    self.durationMs = max(0, durationMs)
    self.isAudioReady = isAudioReady
    self.isOnTrack = isAudioReady && (isOnTrack ?? true)
  }
}

public struct StreamControlCursorSnapshot: Codable, Sendable, Equatable {
  public let ephemeralTaskId: String?
  public let lastAckUtteranceSeq: Int
  public let controllerEpoch: Int
  public let demandRevision: Int
  public let isWindowPaused: Bool
  public let remainingUtteranceCount: Int
  public let remainingMc: Int
  public let supportCode: String?

  public init(
    ephemeralTaskId: String?,
    lastAckUtteranceSeq: Int,
    controllerEpoch: Int = 1,
    demandRevision: Int = 1,
    isWindowPaused: Bool = false,
    remainingUtteranceCount: Int = 0,
    remainingMc: Int = 0,
    supportCode: String? = nil
  ) {
    self.ephemeralTaskId = ephemeralTaskId
    self.lastAckUtteranceSeq = max(0, lastAckUtteranceSeq)
    self.controllerEpoch = max(1, controllerEpoch)
    self.demandRevision = max(1, demandRevision)
    self.isWindowPaused = isWindowPaused
    self.remainingUtteranceCount = max(0, remainingUtteranceCount)
    self.remainingMc = max(0, remainingMc)
    self.supportCode = supportCode
  }

  public var convergedResumeCursor: ConvergedResumeCursor {
    ConvergedResumeCursor(
      ephemeralTaskId: ephemeralTaskId,
      lastAckUtteranceSeq: lastAckUtteranceSeq,
      controllerEpoch: controllerEpoch,
      demandRevision: demandRevision
    )
  }
}

public protocol PlaybackControlling: Sendable {
  func currentState() async -> PlaybackSessionState
  func preparePlayback(postId: String) async
  func startPlayback(postId: String, preferences: DirectorPreferences) async throws
  /// Starts the post with synthesis beginning at `startUnitId` (the listener tapped that block).
  func startPlayback(postId: String, preferences: DirectorPreferences, startUnitId: String?)
    async throws
  func pausePlayback() async
  func resumePlayback() async
  func setPlaybackRate(_ rate: Double) async
  func seek(toMilliseconds positionMs: Int) async
  func handleRemoteNextChapter() async
  func handleRemotePreviousChapter() async
  func addBookmarkAtCurrentPosition(nowEpochMs: Int64) async throws
  func setLockScreenPrivacyEnabled(_ isEnabled: Bool) async
  func transcriptEntries(forPostId postId: String) async -> [PlaybackTranscriptEntry]
  func currentChapterTitle() async -> String?
  func currentPostSourceDomain() async -> String?
  func currentPostSourceLang() async -> String?
  func currentElapsedMs() async -> Int?
  func startOfflineReading(postId: String) async throws
  func currentStreamCursorSnapshot() async -> StreamControlCursorSnapshot?
  func remainingMillicredits() async -> Int?
  func activeSupportCode() async -> String?
}

extension PlaybackControlling {
  public func preparePlayback(postId: String) async {}

  public func startPlayback(
    postId: String, preferences: DirectorPreferences, startUnitId: String?
  ) async throws {
    try await startPlayback(postId: postId, preferences: preferences)
  }

  public func transcriptEntries(forPostId postId: String) async -> [PlaybackTranscriptEntry] {
    []
  }

  public func currentChapterTitle() async -> String? { nil }
  public func currentPostSourceDomain() async -> String? { nil }
  public func currentPostSourceLang() async -> String? { nil }
  public func currentElapsedMs() async -> Int? { nil }

  public func handleRemotePreviousChapter() async {}

  /// Legacy compatibility shim; routes directly to `handleRemotePreviousChapter()`.
  public func handleRemotePreviousOrRewind(prevGuardSec: Double, rewindStepSec: Double) async {
    await handleRemotePreviousChapter()
  }

  public func startOfflineReading(postId: String) async throws {}
  public func currentStreamCursorSnapshot() async -> StreamControlCursorSnapshot? { nil }
  public func remainingMillicredits() async -> Int? { nil }
  public func activeSupportCode() async -> String? { nil }
}
