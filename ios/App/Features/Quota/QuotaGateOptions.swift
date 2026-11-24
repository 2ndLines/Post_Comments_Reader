import Foundation
import SharedKit

struct QuotaGateOptions: Equatable {
  /// nil when the user is already on the top tier.
  let upgradeTarget: SubscriptionTier?
  let isLocalReadingAvailable: Bool
}
