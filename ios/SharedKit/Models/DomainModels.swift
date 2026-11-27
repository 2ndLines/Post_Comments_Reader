import CryptoKit
import Foundation

public enum RegionCode: String, Codable, Sendable, Equatable {
  case cnRegion = "CN-Region"
  case globalRegion = "Global-Region"
}

public enum CacheDomain: String, Codable, Sendable, Equatable {
  case publicDomain = "PUBLIC"
  case privateDomain = "PRIVATE"
}

public enum SubscriptionTier: String, Codable, Sendable, Equatable {
  case free = "FREE"
  case plus = "PLUS"
  case pro = "PRO"
}

public enum DirectorMode: String, Codable, Sendable, Equatable {
  case soloRadio = "SOLO_RADIO"
  case roundtable = "ROUNDTABLE"
  case fireside = "FIRESIDE"
  case rapidFire = "RAPID_FIRE"
  case crowdsourcedList = "CROWDSOURCED_LIST"
}

public enum DensityTier: String, Codable, Sendable, Equatable {
  case brief = "BRIEF"
  case standard = "STANDARD"
  case deep = "DEEP"
}

public enum EmotionTag: String, Codable, Sendable, Equatable {
  case neutral = "NEUTRAL"
  case emphatic = "EMPHATIC"
  case sarcastic = "SARCASTIC"
  case laughing = "LAUGHING"
  case doubtful = "DOUBTFUL"
  case solemn = "SOLEMN"
  case excited = "EXCITED"
  case whisper = "WHISPER"
}

public enum UnitKind: String, Codable, Sendable, Equatable {
  case postBody = "POST_BODY"
  case videoTranscript = "VIDEO_TRANSCRIPT"
  case comment = "COMMENT"
}

public enum MediaOnlyType: String, Codable, Sendable, Equatable {
  case none = "NONE"
  case image = "IMAGE"
}

public enum VideoChapterMode: String, Codable, Sendable, Equatable {
  case none = "NONE"
  case skipBgm = "SKIP_BGM"
  case nativeTrack = "NATIVE_TRACK"
  case localAsrTranslate = "LOCAL_ASR_TRANSLATE"
}

public struct VideoChapterDescriptor: Codable, Sendable, Equatable {
  public let hasVideo: Bool
  public let videoChapterMode: VideoChapterMode
  public let detectedAudioLang: String?

  public init(hasVideo: Bool, videoChapterMode: VideoChapterMode, detectedAudioLang: String?) {
    self.hasVideo = hasVideo
    self.videoChapterMode = videoChapterMode
    self.detectedAudioLang = detectedAudioLang
  }
}

public struct CanonicalUnit: Codable, Sendable, Equatable {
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
    domConfidence: Double = 1.0,
    lineageThreshold: Double = 0.85,
    mediaOnlyType: MediaOnlyType = .none,
    upvotes: Int = 0,
    publishedOffsetHours: Double = 0.0,
    rawText: String
  ) {
    self.unitId = unitId
    self.unitKind = unitKind
    self.authorId = authorId
    self.isAnonymous = isAnonymous
    if domConfidence < lineageThreshold {
      self.parentId = nil
      self.lineageDegraded = true
    } else {
      self.parentId = parentId
      self.lineageDegraded = false
    }
    self.mediaOnlyType = mediaOnlyType
    self.upvotes = upvotes
    self.publishedOffsetHours = max(0.0, publishedOffsetHours)
    let cleaned = DeterministicTextCleaner.clean(rawText)
    self.cleanText = cleaned
    self.textSha256 = DeterministicTextCleaner.computeUnitSha256(
      unitId: unitId,
      authorId: authorId,
      cleanText: cleaned
    )
  }

  public init(
    verifiedUnitId unitId: String,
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
    self.publishedOffsetHours = max(0.0, publishedOffsetHours)
    self.cleanText = cleanText
    self.textSha256 = textSha256
  }

  public init(
    convergedV2UnitId unitId: String,
    unitKind: UnitKind,
    authorId: String,
    isAnonymous: Bool,
    parentId: String? = nil,
    domConfidence: Double = 1.0,
    lineageThreshold: Double = 0.85,
    mediaOnlyType: MediaOnlyType = .none,
    upvotes: Int = 0,
    publishedOffsetHours: Double = 0.0,
    rawText: String
  ) {
    let resolvedParent = domConfidence < lineageThreshold ? nil : parentId
    let degraded = domConfidence < lineageThreshold
    let cleaned = CanonicalSpecV2.cleanCanonicalText(rawText)
    let hash = CanonicalSpecV2.computeUnitHashV2(
      unitId: unitId,
      authorId: authorId,
      cleanText: cleaned
    )
    self.init(
      verifiedUnitId: unitId,
      unitKind: unitKind,
      authorId: authorId,
      isAnonymous: isAnonymous,
      parentId: resolvedParent,
      lineageDegraded: degraded,
      mediaOnlyType: mediaOnlyType,
      upvotes: upvotes,
      publishedOffsetHours: publishedOffsetHours,
      cleanText: cleaned,
      textSha256: hash
    )
  }
}

public struct CanonicalPost: Codable, Sendable, Equatable {
  public let postId: String
  public let sourceUrl: String
  public let sourceDomain: String
  public let clientCacheDomain: CacheDomain
  public let detectedSourceLang: String?
  public let videoChapter: VideoChapterDescriptor
  public let units: [CanonicalUnit]

  public init(
    postId: String,
    sourceUrl: String,
    sourceDomain: String,
    clientCacheDomain: CacheDomain,
    detectedSourceLang: String?,
    videoChapter: VideoChapterDescriptor,
    units: [CanonicalUnit]
  ) {
    self.postId = postId
    self.sourceUrl = sourceUrl
    self.sourceDomain = sourceDomain
    self.clientCacheDomain = clientCacheDomain
    self.detectedSourceLang = detectedSourceLang
    self.videoChapter = videoChapter
    self.units = units
  }
}

public enum DeterministicTextCleaner {
  public static func clean(_ raw: String) -> String {
    var scalars = String.UnicodeScalarView()
    scalars.reserveCapacity(raw.unicodeScalars.count)
    for scalar in raw.unicodeScalars {
      let val = scalar.value
      let isAsciiCtrl = (val < 0x20 && val != 0x09 && val != 0x0A) || val == 0x7F
      let isZeroWidth = (0x200B...0x200F).contains(val) || val == 0xFEFF
      let isBidiOverride = (0x202A...0x202E).contains(val) || (0x2066...0x2069).contains(val)
      if isAsciiCtrl || isZeroWidth || isBidiOverride {
        continue
      }
      scalars.append(scalar)
    }
    var result = String(scalars)
    result = result.replacingOccurrences(of: "&", with: "&amp;")
    result = result.replacingOccurrences(of: "<", with: "&lt;")
    result = result.replacingOccurrences(of: ">", with: "&gt;")
    return result
  }

  public static func computeUnitSha256(unitId: String, authorId: String, cleanText: String)
    -> String
  {
    let payload = "\(unitId)||\(authorId)||\(cleanText)"
    let digest = SHA256.hash(data: Data(payload.utf8))
    return digest.map { String(format: "%02x", $0) }.joined()
  }
}
