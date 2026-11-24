import Combine
import SharedKit
import XCTest

@testable import PostCommentsReader

@MainActor
final class RootRoutingTests: XCTestCase {
  /// Regression: the mini player never appeared because root did not redraw when playback changed.
  func testRootRepublishesWhenNowPlayingChanges() async {
    let model = AppRootModel(
      authenticator: UnconfiguredAccountAuthenticator(), epochMsProvider: { 0 })
    var changes = 0
    let subscription = model.objectWillChange.sink { changes += 1 }
    await model.home.playNow(StubPostLibrary.defaultRecommended[1])
    await model.nowPlaying.refresh()
    XCTAssertGreaterThan(changes, 0)
    XCTAssertNotNil(model.nowPlaying.display.postId)
    subscription.cancel()
  }

  /// Regression: only one modal can be active, so a chain of sheets can no longer swallow the player.
  func testSingleSheetRoute() {
    let model = AppRootModel(
      authenticator: UnconfiguredAccountAuthenticator(), epochMsProvider: { 0 })
    model.sheet = .nowPlaying
    XCTAssertEqual(model.sheet, .nowPlaying)
    model.sheet = .settings
    XCTAssertEqual(model.sheet, .settings)
  }

  func testTappingCardStartsPlaybackAndOpensActions() async {
    let model = AppRootModel(
      authenticator: UnconfiguredAccountAuthenticator(), epochMsProvider: { 0 })
    let card = StubPostLibrary.defaultRecommended[0]
    await model.home.openActions(for: card)
    XCTAssertEqual(model.home.actionTarget, card)
    await model.home.perform(.playNow, on: card)
    XCTAssertNil(model.home.actionTarget)
    await model.nowPlaying.refresh()
    XCTAssertEqual(model.nowPlaying.display.postId, card.postId)
    XCTAssertTrue(model.nowPlaying.display.isPlaying)
  }
}
