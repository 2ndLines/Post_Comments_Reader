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

struct BffAccountMeSummaryWire: Decodable, Sendable {
  let accountId: String
  let displayName: String
  let homeRegion: RegionCode
  let tier: SubscriptionTier
  let supportCode: String?
  let remainingMc: Int
  let grantedMc: Int
  let remainingQuotaPct: Int?
  let quotaResetAtEpochMs: Int64?

  enum CodingKeys: String, CodingKey {
    case accountId = "account_id"
    case displayName = "display_name"
    case homeRegion = "home_region"
    case tier
    case supportCode = "support_code"
    case remainingMc = "remaining_mc"
    case grantedMc = "granted_mc"
    case remainingQuotaPct = "remaining_quota_pct"
    case quotaResetAtEpochMs = "quota_reset_at_epoch_ms"
  }

  var resolvedRemainingQuotaPct: Int {
    guard remainingMc > 0 else { return 0 }
    if let remainingQuotaPct {
      return QuotaDisplayFormatter.clampedPercentage(remainingQuotaPct)
    }
    return QuotaDisplayFormatter.clampedPercentage(remainingMc: remainingMc, grantedMc: grantedMc)
  }
}

struct BffQuotaReferenceRateWire: Decodable, Sendable, Equatable {
  let category: String
  let pointsPerUnit: Double
  let unitKey: String

  enum CodingKeys: String, CodingKey {
    case category
    case pointsPerUnit = "points_per_unit"
    case unitKey = "unit_key"
  }

  func toDisplay() -> QuotaReferenceRateDisplay {
    QuotaReferenceRateDisplay(
      category: category,
      pointsPerUnit: pointsPerUnit,
      unitKey: unitKey
    )
  }
}

struct BffAccountMeFullWire: Decodable, Sendable {
  let account: BffAccountMeSummaryWire
  let iosPrefs: BffRemoteIosPrefsWire?
  let quotaReferenceRates: [BffQuotaReferenceRateWire]?

  enum CodingKeys: String, CodingKey {
    case account
    case iosPrefs = "ios_prefs"
    case quotaReferenceRates = "quota_reference_rates"
  }
}

struct RemoteAccountProfileSnapshot: Sendable, Equatable {
  let summary: AccountSummary
  let remainingMc: Int
  let remainingQuotaPct: Int
  let quotaResetAtEpochMs: Int64?
  let quotaReferenceRates: [QuotaReferenceRateDisplay]
  let targetLanguageCode: String?
  let passthroughLanguageCodes: Set<String>?
  let perPostOverride: PerPostOverride?
  let directorPreferences: DirectorPreferences?

  init(
    summary: AccountSummary,
    remainingMc: Int,
    remainingQuotaPct: Int = 0,
    quotaResetAtEpochMs: Int64? = nil,
    quotaReferenceRates: [QuotaReferenceRateDisplay] = [],
    targetLanguageCode: String?,
    passthroughLanguageCodes: Set<String>?,
    perPostOverride: PerPostOverride?,
    directorPreferences: DirectorPreferences?
  ) {
    self.summary = summary
    self.remainingMc = remainingMc
    self.remainingQuotaPct = QuotaDisplayFormatter.clampedPercentage(remainingQuotaPct)
    self.quotaResetAtEpochMs = quotaResetAtEpochMs
    self.quotaReferenceRates = quotaReferenceRates
    self.targetLanguageCode = targetLanguageCode
    self.passthroughLanguageCodes = passthroughLanguageCodes
    self.perPostOverride = perPostOverride
    self.directorPreferences = directorPreferences
  }
}
