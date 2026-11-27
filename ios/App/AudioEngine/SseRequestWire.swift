import Foundation
import SharedKit

public struct ResumeCursorWire: Codable, Sendable, Equatable {
  public let ephemeralTaskId: String?
  public let lastAckUtteranceSeq: Int
  public let controllerEpoch: Int
  public let demandRevision: Int

  public init(
    ephemeralTaskId: String?,
    lastAckUtteranceSeq: Int,
    controllerEpoch: Int = 1,
    demandRevision: Int = 1
  ) {
    self.ephemeralTaskId = ephemeralTaskId
    self.lastAckUtteranceSeq = max(0, lastAckUtteranceSeq)
    self.controllerEpoch = max(1, controllerEpoch)
    self.demandRevision = max(1, demandRevision)
  }

  enum CodingKeys: String, CodingKey {
    case ephemeralTaskId = "ephemeral_task_id"
    case lastAckUtteranceSeq = "last_ack_utterance_seq"
    case controllerEpoch = "controller_epoch"
    case demandRevision = "demand_revision"
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    self.ephemeralTaskId = try container.decodeIfPresent(String.self, forKey: .ephemeralTaskId)
    self.lastAckUtteranceSeq = try container.decode(Int.self, forKey: .lastAckUtteranceSeq)
    self.controllerEpoch = max(
      1, try container.decodeIfPresent(Int.self, forKey: .controllerEpoch) ?? 1)
    self.demandRevision = max(
      1, try container.decodeIfPresent(Int.self, forKey: .demandRevision) ?? 1)
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(ephemeralTaskId, forKey: .ephemeralTaskId)
    try container.encode(lastAckUtteranceSeq, forKey: .lastAckUtteranceSeq)
    try container.encode(controllerEpoch, forKey: .controllerEpoch)
    try container.encode(demandRevision, forKey: .demandRevision)
  }
}

public struct OrchestrateRequestWire: Codable, Sendable, Equatable {
  public let postId: String
  public let sourceDomain: String
  public let clientCacheDomain: CacheDomain
  public let languagePrefs: LanguagePreferences
  public let directorPrefs: DirectorPrefsWire
  public let videoChapter: VideoChapterWire
  public let controllerEpoch: Int
  public let demandRevision: Int
  public let resumeCursor: ResumeCursorWire?
  /// Synthesis starts at this unit; nil plays from the top.
  public let startUnitId: String?
  public let units: [CanonicalUnitWire]

  public init(
    post: CanonicalPost,
    languagePrefs: LanguagePreferences,
    directorPrefs: DirectorPreferences,
    resumeCursor: ResumeCursorWire?,
    startUnitId: String? = nil,
    controllerEpoch: Int = 1,
    demandRevision: Int = 1
  ) {
    self.postId = post.postId
    self.sourceDomain = post.sourceDomain
    self.clientCacheDomain = post.clientCacheDomain
    self.languagePrefs = languagePrefs
    self.directorPrefs = DirectorPrefsWire(from: directorPrefs)
    self.videoChapter = VideoChapterWire(from: post.videoChapter)
    self.controllerEpoch = max(1, controllerEpoch)
    self.demandRevision = max(1, demandRevision)
    self.resumeCursor = resumeCursor
    self.startUnitId = startUnitId
    self.units = post.units.map { CanonicalUnitWire(from: $0) }
  }

  enum CodingKeys: String, CodingKey {
    case postId = "post_id"
    case sourceDomain = "source_domain"
    case clientCacheDomain = "client_cache_domain"
    case languagePrefs = "language_prefs"
    case directorPrefs = "director_prefs"
    case videoChapter = "video_chapter"
    case controllerEpoch = "controller_epoch"
    case demandRevision = "demand_revision"
    case resumeCursor = "resume_cursor"
    case startUnitId = "start_unit_id"
    case units
  }
}
