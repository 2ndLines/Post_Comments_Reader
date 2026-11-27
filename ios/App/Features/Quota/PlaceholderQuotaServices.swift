import Foundation
import SharedKit

/// Placeholder: plenty of quota, so the gate never shows until the real quota source exists.
struct PlaceholderQuotaServices: QuotaGateServicing {
  /// Debug builds only: launch with `-dev.quota.exhausted YES` to see the quota gate.
  private static var isExhaustedForDebugging: Bool {
    #if DEBUG
      UserDefaults.standard.bool(forKey: "dev.quota.exhausted")
    #else
      false
    #endif
  }

  func status(forPostId postId: String) async -> QuotaStatus {
    QuotaStatus(
      remainingMc: Self.isExhaustedForDebugging ? 0 : Int.max,
      grantedMc: Int.max,
      tier: .free,
      isCachedSameVersion: false,
      isLocalReadingAvailable: true)
  }
  func startLocalReading(postId: String) async {}
  func upgrade(to tier: SubscriptionTier) async -> Bool { false }
}
