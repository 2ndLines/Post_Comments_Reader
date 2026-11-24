import Foundation
import SharedKit

/// Quota, local reading and upgrade seams; the real store and billing arrive later.
protocol QuotaGateServicing: Sendable {
  func status(forPostId postId: String) async -> QuotaStatus
  func startLocalReading(postId: String) async
  /// Returns whether the upgrade completed.
  func upgrade(to tier: SubscriptionTier) async -> Bool
}
