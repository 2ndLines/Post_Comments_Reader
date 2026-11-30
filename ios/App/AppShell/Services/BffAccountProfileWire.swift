import Foundation
import SharedKit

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
