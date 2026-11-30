import Foundation
import SharedKit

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
