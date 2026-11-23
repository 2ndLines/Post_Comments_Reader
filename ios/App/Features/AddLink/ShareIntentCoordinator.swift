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

/// Routes shared links: held while signed out, handed to capture only after sign-in, dropped on abandon.
@MainActor
final class ShareIntentCoordinator {
  private let store: any PendingShareIntentHandling
  private let epochMsProvider: @Sendable () -> Int64
  private let process: (URL) async -> Void
  private(set) var isSignedIn = false

  init(
    store: any PendingShareIntentHandling,
    epochMsProvider: @escaping @Sendable () -> Int64,
    process: @escaping (URL) async -> Void
  ) {
    self.store = store
    self.epochMsProvider = epochMsProvider
    self.process = process
  }

  func receive(url: URL) async {
    if isSignedIn {
      await process(url)
    } else {
      await store.holdUntilSignedIn(
        PendingShareIntent(url: url, receivedAtEpochMs: epochMsProvider()))
    }
  }

  func phaseDidChange(_ phase: AuthPhase?) async {
    guard let phase else { return }
    isSignedIn = phase.isSignedIn
    if phase.isSignedIn,
      let intent = await store.resolveAfterSignIn(nowEpochMs: epochMsProvider())
    {
      await process(intent.url)
    }
  }

  /// The user left sign-in without finishing: nothing stays behind.
  func signInAbandoned() async { await store.discard() }
}
