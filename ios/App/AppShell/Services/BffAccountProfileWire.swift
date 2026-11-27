import Foundation
import SharedKit

struct BffAccountPostsResponseWire: Decodable, Sendable {
  let items: [BffAccountPostItemWire]
}

struct BffAccountPostItemWire: Decodable, Sendable {
  let postId: String
  let title: String
  let sourceDomain: String
  let sourceUrl: String
  let excerpt: String
  let mediaKind: PostMediaKind
  let isSample: Bool
  let isFavorite: Bool
  let estimatedDurationSec: Int?

  enum CodingKeys: String, CodingKey {
    case postId = "post_id"
    case title
    case sourceDomain = "source_domain"
    case sourceUrl = "source_url"
    case excerpt
    case mediaKind = "media_kind"
    case isSample = "is_sample"
    case isFavorite = "is_favorite"
    case estimatedDurationSec = "estimated_duration_sec"
  }

  func toPostCardModel(isFavoriteOverride: Bool) -> PostCardModel {
    PostCardModel(
      postId: postId,
      title: title,
      sourceDomain: sourceDomain,
      sourceUrl: URL(string: sourceUrl),
      excerpt: excerpt,
      mediaKind: mediaKind,
      estimatedDurationSec: estimatedDurationSec,
      isSample: isSample,
      isFavorite: isFavoriteOverride || isFavorite
    )
  }
}

struct BffRemoteLanguagePrefsWire: Codable, Sendable, Equatable {
  let targetLang: String
  let passthroughLangs: [String]
  let perPostOverride: String

  enum CodingKeys: String, CodingKey {
    case targetLang = "target_lang"
    case passthroughLangs = "passthrough_langs"
    case perPostOverride = "per_post_override"
  }

  func toAudioLanguagePreferences() -> LanguagePreferences {
    let target = TargetLanguageCode(rawValue: targetLang) ?? .zhCn
    let passthrough = passthroughLangs.compactMap { TargetLanguageCode(rawValue: $0) }
    let overrideMode = PerPostOverride(rawValue: perPostOverride) ?? .auto
    return LanguagePreferences(
      targetLang: target,
      passthroughLangs: passthrough,
      perPostOverride: overrideMode
    )
  }
}

struct BffRemoteDirectorPrefsWire: Codable, Sendable, Equatable {
  let mode: DirectorMode
  let densityTier: DensityTier
  let opMustRead: Bool
  let pitfallBoost: Bool
  let filterLowInfo: Bool

  enum CodingKeys: String, CodingKey {
    case mode = "playback_style"
    case densityTier = "density_tier"
    case opMustRead = "op_must_read"
    case pitfallBoost = "pitfall_boost"
    case filterLowInfo = "filter_low_info"
  }

  init(from prefs: DirectorPreferences) {
    self.mode = prefs.mode
    self.densityTier = prefs.densityTier
    self.opMustRead = prefs.isOpMustRead
    self.pitfallBoost = prefs.isPitfallBoostEnabled
    self.filterLowInfo = prefs.shouldFilterLowInfo
  }

  func toDirectorPreferences() -> DirectorPreferences {
    DirectorPreferences(
      mode: mode,
      densityTier: densityTier,
      isOpMustRead: opMustRead,
      isPitfallBoostEnabled: pitfallBoost,
      shouldFilterLowInfo: filterLowInfo
    )
  }
}

struct BffRemoteIosPrefsWire: Codable, Sendable, Equatable {
  let languagePrefs: BffRemoteLanguagePrefsWire?
  let directorPrefs: BffRemoteDirectorPrefsWire?

  enum CodingKeys: String, CodingKey {
    case languagePrefs = "language_prefs"
    case directorPrefs = "director_prefs"
  }
}

struct BffAccountMeFullWire: Decodable, Sendable {
  let account: BffAccountSummaryWire
  let iosPrefs: BffRemoteIosPrefsWire?

  enum CodingKeys: String, CodingKey {
    case account
    case iosPrefs = "ios_prefs"
  }
}

struct RemoteAccountProfileSnapshot: Sendable, Equatable {
  let summary: AccountSummary
  let remainingMc: Int
  let targetLanguageCode: String?
  let passthroughLanguageCodes: Set<String>?
  let perPostOverride: PerPostOverride?
  let directorPreferences: DirectorPreferences?
}
