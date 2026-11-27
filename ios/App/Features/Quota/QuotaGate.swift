import Foundation
import SharedKit

struct QuotaStatus: Equatable {
  let remainingMc: Int
  let grantedMc: Int
  let tier: SubscriptionTier
  let isCachedSameVersion: Bool
  let isLocalReadingAvailable: Bool

  init(
    remainingMc: Int,
    grantedMc: Int = 0,
    tier: SubscriptionTier,
    isCachedSameVersion: Bool,
    isLocalReadingAvailable: Bool
  ) {
    self.remainingMc = max(0, remainingMc)
    self.grantedMc = max(0, grantedMc)
    self.tier = tier
    self.isCachedSameVersion = isCachedSameVersion
    self.isLocalReadingAvailable = isLocalReadingAvailable
  }
}
