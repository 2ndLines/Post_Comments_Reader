import Foundation
import SharedKit

public enum TargetLanguageCode: String, Codable, Sendable, Equatable {
  case zhCn = "zh-CN"
  case zhTw = "zh-TW"
  case enUs = "en-US"
  case enGb = "en-GB"
  case jaJp = "ja-JP"
  case koKr = "ko-KR"
  case esEs = "es-ES"
  case frFr = "fr-FR"
  case deDe = "de-DE"
  case ptBr = "pt-BR"
  case itIt = "it-IT"
  case ruRu = "ru-RU"
  case idId = "id-ID"
  case thTh = "th-TH"
  case viVn = "vi-VN"
  case arSa = "ar-SA"
}

public enum PerPostOverride: String, Codable, Sendable, Equatable {
  case auto = "AUTO"
  case translatedOnly = "TRANSLATED_ONLY"
  case originalAudio = "ORIGINAL_AUDIO"
}

public struct LanguagePreferences: Codable, Sendable, Equatable {
  public let targetLang: TargetLanguageCode
  public let passthroughLangs: [TargetLanguageCode]
  public let perPostOverride: PerPostOverride

  public init(
    targetLang: TargetLanguageCode = .zhCn,
    passthroughLangs: [TargetLanguageCode] = [.zhCn],
    perPostOverride: PerPostOverride = .auto
  ) {
    self.targetLang = targetLang
    self.passthroughLangs = passthroughLangs
    self.perPostOverride = perPostOverride
  }

  enum CodingKeys: String, CodingKey {
    case targetLang = "target_lang"
    case passthroughLangs = "passthrough_langs"
    case perPostOverride = "per_post_override"
  }
}

public struct DirectorPrefsWire: Codable, Sendable, Equatable {
  public let mode: DirectorMode
  public let densityTier: DensityTier
  public let opMustRead: Bool
  public let pitfallBoost: Bool
  public let filterLowInfo: Bool

  public init(from prefs: DirectorPreferences) {
    self.mode = prefs.mode
    self.densityTier = prefs.densityTier
    self.opMustRead = prefs.isOpMustRead
    self.pitfallBoost = prefs.isPitfallBoostEnabled
    self.filterLowInfo = prefs.shouldFilterLowInfo
  }

  enum CodingKeys: String, CodingKey {
    case mode
    case densityTier = "density_tier"
    case opMustRead = "op_must_read"
    case pitfallBoost = "pitfall_boost"
    case filterLowInfo = "filter_low_info"
  }
}

public struct VideoChapterWire: Codable, Sendable, Equatable {
  public let hasVideo: Bool
  public let videoChapterMode: VideoChapterMode
  public let detectedAudioLang: String?

  public init(from descriptor: VideoChapterDescriptor) {
    self.hasVideo = descriptor.hasVideo
    self.videoChapterMode = descriptor.videoChapterMode
    self.detectedAudioLang = descriptor.detectedAudioLang
  }

  enum CodingKeys: String, CodingKey {
    case hasVideo = "has_video"
    case videoChapterMode = "video_chapter_mode"
    case detectedAudioLang = "detected_audio_lang"
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(hasVideo, forKey: .hasVideo)
    try container.encode(videoChapterMode, forKey: .videoChapterMode)
    try container.encode(detectedAudioLang, forKey: .detectedAudioLang)
  }
}

public struct CanonicalUnitWire: Codable, Sendable, Equatable {
  public let unitId: String
  public let unitKind: UnitKind
  public let authorId: String
  public let isAnonymous: Bool
  public let parentId: String?
  public let lineageDegraded: Bool
  public let mediaOnlyType: MediaOnlyType
  public let upvotes: Int
  public let publishedOffsetHours: Double
  public let cleanText: String
  public let textSha256: String

  public init(
    unitId: String,
    unitKind: UnitKind,
    authorId: String,
    isAnonymous: Bool,
    parentId: String?,
    lineageDegraded: Bool,
    mediaOnlyType: MediaOnlyType,
    upvotes: Int,
    publishedOffsetHours: Double,
    cleanText: String,
    textSha256: String
  ) {
    self.unitId = unitId
    self.unitKind = unitKind
    self.authorId = authorId
    self.isAnonymous = isAnonymous
    self.parentId = parentId
    self.lineageDegraded = lineageDegraded
    self.mediaOnlyType = mediaOnlyType
    self.upvotes = upvotes
    self.publishedOffsetHours = publishedOffsetHours
    self.cleanText = cleanText
    self.textSha256 = textSha256
  }

  public init(from unit: CanonicalUnit) {
    self.unitId = unit.unitId
    self.unitKind = unit.unitKind
    self.authorId = unit.authorId
    self.isAnonymous = unit.isAnonymous
    self.parentId = unit.parentId
    self.lineageDegraded = unit.lineageDegraded
    self.mediaOnlyType = unit.mediaOnlyType
    self.upvotes = unit.upvotes
    self.publishedOffsetHours = unit.publishedOffsetHours
    self.cleanText = unit.cleanText
    self.textSha256 = unit.textSha256
  }

  enum CodingKeys: String, CodingKey {
    case unitId = "unit_id"
    case unitKind = "unit_kind"
    case authorId = "author_id"
    case isAnonymous = "is_anonymous"
    case parentId = "parent_id"
    case lineageDegraded = "lineage_degraded"
    case mediaOnlyType = "media_only_type"
    case upvotes
    case publishedOffsetHours = "published_offset_hours"
    case cleanText = "clean_text"
    case textSha256 = "text_sha256"
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(unitId, forKey: .unitId)
    try container.encode(unitKind, forKey: .unitKind)
    try container.encode(authorId, forKey: .authorId)
    try container.encode(isAnonymous, forKey: .isAnonymous)
    try container.encode(parentId, forKey: .parentId)
    try container.encode(lineageDegraded, forKey: .lineageDegraded)
    try container.encode(mediaOnlyType, forKey: .mediaOnlyType)
    try container.encode(upvotes, forKey: .upvotes)
    try container.encode(publishedOffsetHours, forKey: .publishedOffsetHours)
    try container.encode(cleanText, forKey: .cleanText)
    try container.encode(textSha256, forKey: .textSha256)
  }
}

public struct ResumeCursorWire: Codable, Sendable, Equatable {
  public let ephemeralTaskId: String?
  public let lastAckUtteranceSeq: Int

  public init(ephemeralTaskId: String?, lastAckUtteranceSeq: Int) {
    self.ephemeralTaskId = ephemeralTaskId
    self.lastAckUtteranceSeq = lastAckUtteranceSeq
  }

  enum CodingKeys: String, CodingKey {
    case ephemeralTaskId = "ephemeral_task_id"
    case lastAckUtteranceSeq = "last_ack_utterance_seq"
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(ephemeralTaskId, forKey: .ephemeralTaskId)
    try container.encode(lastAckUtteranceSeq, forKey: .lastAckUtteranceSeq)
  }
}

public struct OrchestrateRequestWire: Codable, Sendable, Equatable {
  public let postId: String
  public let sourceDomain: String
  public let clientCacheDomain: CacheDomain
  public let languagePrefs: LanguagePreferences
  public let directorPrefs: DirectorPrefsWire
  public let videoChapter: VideoChapterWire
  public let resumeCursor: ResumeCursorWire?
  public let units: [CanonicalUnitWire]

  public init(
    post: CanonicalPost,
    languagePrefs: LanguagePreferences,
    directorPrefs: DirectorPreferences,
    resumeCursor: ResumeCursorWire?
  ) {
    self.postId = post.postId
    self.sourceDomain = post.sourceDomain
    self.clientCacheDomain = post.clientCacheDomain
    self.languagePrefs = languagePrefs
    self.directorPrefs = DirectorPrefsWire(from: directorPrefs)
    self.videoChapter = VideoChapterWire(from: post.videoChapter)
    self.resumeCursor = resumeCursor
    self.units = post.units.map { CanonicalUnitWire(from: $0) }
  }

  enum CodingKeys: String, CodingKey {
    case postId = "post_id"
    case sourceDomain = "source_domain"
    case clientCacheDomain = "client_cache_domain"
    case languagePrefs = "language_prefs"
    case directorPrefs = "director_prefs"
    case videoChapter = "video_chapter"
    case resumeCursor = "resume_cursor"
    case units
  }
}

public struct AudioDescriptor: Codable, Sendable, Equatable {
  public let streamUrl: String
  public let durationMs: Int
  public let audioSha256: String

  public init(streamUrl: String, durationMs: Int, audioSha256: String) {
    self.streamUrl = streamUrl
    self.durationMs = durationMs
    self.audioSha256 = audioSha256
  }

  enum CodingKeys: String, CodingKey {
    case streamUrl = "stream_url"
    case durationMs = "duration_ms"
    case audioSha256 = "audio_sha256"
  }
}
