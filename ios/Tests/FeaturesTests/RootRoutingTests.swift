import Foundation
import Observation
import SharedKit
import Synchronization
import Testing

@testable import PostCommentsCore

@MainActor
struct RootRoutingTests {
  /// Regression: the mini player never appeared because root did not redraw when playback changed.
  /// With `@Observable`, the root view redraws iff a property it read changes; assert that reading
  /// `nowPlaying.display` (what the mini player renders) is invalidated by starting playback.
  @Test func `Root observation fires when now playing changes`() async throws {
    let model = AppRootModel(
      authenticator: UnconfiguredAccountAuthenticator(), epochMsProvider: { 0 })
    let fired = ObservationFlag()
    withObservationTracking {
      _ = model.nowPlaying.display
    } onChange: {
      fired.raise()
    }
    await model.home.playNow(StubPostLibrary.defaultRecommended[1])
    let deadline = ContinuousClock.now + .seconds(5)
    await model.nowPlaying.refresh()
    while model.nowPlaying.display.postId == nil, ContinuousClock.now < deadline {
      try await Task.sleep(for: .milliseconds(20))
      await model.nowPlaying.refresh()
    }
    #expect(model.nowPlaying.display.postId != nil)
    #expect(fired.isRaised)
  }

  /// Regression: only one modal can be active, so a chain of sheets can no longer swallow the player.
  @Test func `Single sheet route`() {
    let model = AppRootModel(
      authenticator: UnconfiguredAccountAuthenticator(), epochMsProvider: { 0 })
    model.sheet = .nowPlaying
    #expect(model.sheet == .nowPlaying)
    model.sheet = .search
    #expect(model.sheet == .search)
  }

  @Test func `Tapping card starts playback and opens actions`() async {
    let model = AppRootModel(
      authenticator: UnconfiguredAccountAuthenticator(), epochMsProvider: { 0 })
    let card = StubPostLibrary.defaultRecommended[0]
    await model.home.openActions(for: card)
    #expect(model.home.actionTarget == card)
    await model.home.perform(.playNow, on: card)
    #expect(model.home.actionTarget == nil)
    await model.nowPlaying.refresh()
    #expect(model.nowPlaying.display.postId == card.postId)
    #expect(model.nowPlaying.display.isPlaying)
  }

  @Test func `Returning signed out user skips onboarding to welcome`() {
    #expect(OnboardingState.initialStep(hasCompleted: false) == .intro(0))
    #expect(OnboardingState.initialStep(hasCompleted: true) == .welcome)
  }
}

/// Sendable one-shot flag for observation `onChange` callbacks (actor/lock-isolated, no escape hatch).
private final class ObservationFlag: Sendable {
  private let state = Mutex(false)
  func raise() { state.withLock { $0 = true } }
  var isRaised: Bool { state.withLock { $0 } }
}
