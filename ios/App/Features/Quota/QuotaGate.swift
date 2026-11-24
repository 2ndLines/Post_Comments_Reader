import Foundation
import SharedKit

/// How a cloud synthesis was requested; only new launches can hit the gate (PRD 11.3).
enum LaunchSource: Equatable {
  case queueCard, nextPrevious, bookmarkJump
  /// Pasting a link or sharing only enqueues the post and never starts playback.
  case enqueueOnly
}

struct QuotaStatus: Equatable {
  let remainingQuotaMs: Int
  let tier: SubscriptionTier
  let isCachedSameVersion: Bool
  let isLocalReadingAvailable: Bool
}

struct QuotaGateOptions: Equatable {
  /// nil when the user is already on the top tier.
  let upgradeTarget: SubscriptionTier?
  let isLocalReadingAvailable: Bool
}

enum QuotaGateOutcome: Equatable {
  case proceed
  case gate(QuotaGateOptions)
}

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

enum QuotaGateChoice: Equatable {
  case upgrade, localReading, cancel
}

/// Quota, local reading and upgrade seams; the real store and billing arrive later.
protocol QuotaGateServicing: Sendable {
  func status(forPostId postId: String) async -> QuotaStatus
  func startLocalReading(postId: String) async
  /// Returns whether the upgrade completed.
  func upgrade(to tier: SubscriptionTier) async -> Bool
}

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
      remainingQuotaMs: Self.isExhaustedForDebugging ? 0 : Int.max, tier: .free,
      isCachedSameVersion: false, isLocalReadingAvailable: true)
  }
  func startLocalReading(postId: String) async {}
  func upgrade(to tier: SubscriptionTier) async -> Bool { false }
}
