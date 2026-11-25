import XCTest

final class HomeSearchAndAddLinkUITests: XCTestCase {
  override func setUpWithError() throws {
    continueAfterFailure = false
  }

  @MainActor
  func testHomeScrollTabsActionsSearchAndAddLinkFlow() {
    let app = UITestLauncher.launch(signedIn: true, skipOnboarding: true)

    let recommendedTab = app.buttons["home.tab.recommended"]
    let favoritesTab = app.buttons["home.tab.favorites"]
    XCTAssertTrue(recommendedTab.waitForExistence(timeout: 5))
    XCTAssertTrue(favoritesTab.exists)

    // Real vertical scrolling on the Home feed list.
    let feedScroll = app.scrollViews["home.scrollView"]
    XCTAssertTrue(feedScroll.waitForExistence(timeout: 5))
    feedScroll.swipeUp()
    let lowerRecommendedCard = app.buttons["home.postCard.post-rec-lobsters-rust-audio"]
    XCTAssertTrue(lowerRecommendedCard.waitForExistence(timeout: 3))
    feedScroll.swipeDown()

    // Open card action sheet and dismiss via swipe-down gesture.
    let moreButton = app.buttons["home.postCardMore.post-sample-en-sqlite"]
    moreButton.waitAndTap()
    let closeActionSheetButton = app.buttons["关闭"]
    XCTAssertTrue(closeActionSheetButton.waitForExistence(timeout: 3))
    closeActionSheetButton.tap()

    // Switch to 收藏 tab and verify favorite cards render.
    favoritesTab.tap()
    XCTAssertTrue(
      app.buttons["home.postCard.post-zh-commute-headphone"].waitForExistence(timeout: 5)
    )
    recommendedTab.tap()

    // Search flow: open sheet, type query, verify filtered card, clear, and close.
    app.buttons["home.searchButton"].waitAndTap()
    let queryField = app.textFields["search.queryField"]
    queryField.waitAndTap()
    queryField.typeText("SQLite")
    XCTAssertTrue(
      app.buttons["home.postCard.post-sample-en-sqlite"].waitForExistence(timeout: 5)
    )
    app.buttons["search.clearButton"].waitAndTap()
    app.buttons["关闭"].waitAndTap()

    // Add Link flow: open sheet, type URL into TextEditor, submit, and confirm adding to playlist.
    app.buttons["home.addButton"].waitAndTap()
    let urlInput = app.textViews["addLink.urlInput"]
    urlInput.waitAndTap()
    urlInput.typeText("https://news.ycombinator.com/item?id=420001")

    app.buttons["addLink.submitButton"].waitAndTap()
    app.buttons["addLink.confirmAddToPlaylist"].waitAndTap()

    XCTAssertTrue(recommendedTab.waitForExistence(timeout: 5))
  }
}
