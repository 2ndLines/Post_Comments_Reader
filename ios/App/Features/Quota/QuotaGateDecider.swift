import Foundation
import SharedKit

enum QuotaGateDecider {
  static func decide(isSample: Bool, source: LaunchSource, status: QuotaStatus) -> QuotaGateOutcome
  {
    if isSample || source == .enqueueOnly || status.isCachedSameVersion { return .proceed }
    guard status.remainingQuotaMs <= 0 else { return .proceed }
    return .gate(
      QuotaGateOptions(
        upgradeTarget: nextTier(after: status.tier),
        isLocalReadingAvailable: status.isLocalReadingAvailable))
  }

  static func nextTier(after tier: SubscriptionTier) -> SubscriptionTier? {
    switch tier {
    case .free: return .plus
    case .plus: return .pro
    case .pro: return nil
    }
  }
}
