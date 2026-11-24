import Foundation
import SharedKit

/// Holds a link shared before sign-in and releases it only once sign-in has fully completed.
actor InMemoryPendingShareIntentStore: PendingShareIntentHandling {
  static let timeToLiveSec = 600
  private var held: PendingShareIntent?

  func holdUntilSignedIn(_ intent: PendingShareIntent) async { held = intent }

  func resolveAfterSignIn(nowEpochMs: Int64) async -> PendingShareIntent? {
    defer { held = nil }
    guard let intent = held,
      !intent.isExpired(nowEpochMs: nowEpochMs, timeToLiveSec: Self.timeToLiveSec)
    else { return nil }
    return intent
  }

  func discard() async { held = nil }
}
