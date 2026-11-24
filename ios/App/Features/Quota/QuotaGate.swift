import Foundation
import SharedKit

struct QuotaStatus: Equatable {
  let remainingQuotaMs: Int
  let tier: SubscriptionTier
  let isCachedSameVersion: Bool
  let isLocalReadingAvailable: Bool
}
