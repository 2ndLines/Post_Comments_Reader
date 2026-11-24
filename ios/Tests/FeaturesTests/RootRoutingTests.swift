import Combine
import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

@MainActor
struct RootRoutingTests {
  /// Regression: the mini player never appeared because root did not redraw when playback changed.
  @Test func `Root republishes when now playing changes`() async {
    let model = AppRootModel(
      authenticator: UnconfiguredAccountAuthenticator(), epochMsProvider: { 0 })
    var changes = 0
    let subscription = model.objectWillChange.sink { changes += 1 }
    await model.home.playNow(StubPostLibrary.defaultRecommended[1])
    await model.nowPlaying.refresh()
    #expect(changes > 0)
    #expect(model.nowPlaying.display.postId != nil)
    subscription.cancel()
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
