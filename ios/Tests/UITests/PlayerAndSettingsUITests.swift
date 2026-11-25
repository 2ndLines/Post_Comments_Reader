import XCTest

final class PlayerAndSettingsUITests: XCTestCase {
  override func setUpWithError() throws {
    continueAfterFailure = false
  }

  @MainActor
  func testPlaybackControlsTranscriptScrollSheetsAndSettingsNavigation() {
    let app = UITestLauncher.launch(signedIn: true, skipOnboarding: true)

    // Tap a post card to start playback and reveal the mini player.
    let firstCard = app.buttons["home.postCard.post-sample-en-sqlite"]
    firstCard.waitAndTap()

    let miniOpen = app.buttons["miniPlayer.openButton"]
    XCTAssertTrue(miniOpen.waitForExistence(timeout: 5))
    app.buttons["miniPlayer.playPauseButton"].waitAndTap()
    miniOpen.tap()

    // Verify full-screen player controls: play/pause, line navigation, rate cycling, translation, favorite.
    let playPause = app.buttons["player.playPauseButton"]
    XCTAssertTrue(playPause.waitForExistence(timeout: 5))
    playPause.tap()

    let rateButton = app.buttons["player.rateButton"]
    XCTAssertTrue(rateButton.exists)
    let initialRateLabel = rateButton.label
    rateButton.tap()
    XCTAssertNotEqual(rateButton.label, initialRateLabel)

    app.buttons["player.translateButton"].waitAndTap()
    app.buttons["player.favoriteButton"].waitAndTap()

    let nextLineButton = app.buttons["player.nextLineButton"]
    if nextLineButton.isEnabled {
      nextLineButton.tap()
    }

    // Real vertical scroll gesture inside the transcript ScrollView.
    let transcriptScroll = app.scrollViews["player.scrollView"]
    XCTAssertTrue(transcriptScroll.waitForExistence(timeout: 3))
    transcriptScroll.swipeUp()
    transcriptScroll.swipeDown()

    // Open playback options sheet, drill into director preferences, and close.
    app.buttons["player.optionsButton"].waitAndTap()
    let directorRow = app.buttons.containing(
      NSPredicate(format: "label CONTAINS %@", "编导偏好")
    ).firstMatch
    directorRow.waitAndTap()
    app.buttons["关闭"].firstMatch.waitAndTap()
    app.buttons["关闭"].firstMatch.waitAndTap()

    // Open playlist sheet and dismiss.
    app.buttons["player.playlistButton"].waitAndTap()
    app.buttons["关闭"].firstMatch.waitAndTap()

    // Collapse full-screen player back to Home.
    app.buttons["player.closeButton"].waitAndTap()
    XCTAssertTrue(app.buttons["home.moreButton"].waitForExistence(timeout: 5))

    // Open Settings via Home overflow menu, scroll list, and navigate into sub-pages.
    app.buttons["home.moreButton"].tap()
    app.buttons["设置"].waitAndTap()

    let playbackRow = app.buttons["settings.row.playback"]
    playbackRow.waitAndTap()
    app.buttons["返回"].firstMatch.waitAndTap()

    app.swipeUp()
    let appearanceRow = app.buttons["settings.row.appearance"]
    appearanceRow.waitAndTap()
    app.buttons["返回"].firstMatch.waitAndTap()
  }
}
