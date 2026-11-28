import XCTest

final class V14FeaturesUITests: XCTestCase {
  override func setUpWithError() throws {
    continueAfterFailure = false
  }

  @MainActor
  func testAddLinkThreeActionsPlaybackRateZeroPointSevenFiveAndPlayerComplaint() {
    let app = UITestLauncher.launch(signedIn: true, skipOnboarding: true)

    // Verify Add Link 3-action confirmation sheet (立即播放 / 接下来播放 / 加入播放列表).
    app.buttons["home.addButton"].waitAndTap()
    let urlInput = app.textViews["addLink.urlInput"]
    urlInput.waitAndTap()
    urlInput.typeText("https://news.ycombinator.com/item?id=510001")
    app.buttons["addLink.submitButton"].waitAndTap()

    let playNowButton = app.buttons["addLink.confirmPlayNow"]
    XCTAssertTrue(playNowButton.waitForExistence(timeout: 5))
    XCTAssertTrue(app.buttons["addLink.confirmPlayNext"].exists)
    XCTAssertTrue(app.buttons["addLink.confirmAddToPlaylist"].exists)
    playNowButton.tap()

    // Full player opens; verify 0.75× playback rate is reachable in the rate cycle.
    let rateButton = app.buttons["player.rateButton"]
    XCTAssertTrue(rateButton.waitForExistence(timeout: 5))
    var sawZeroPointSevenFive = rateButton.label.contains("0.75")
    for _ in 0..<5 where !sawZeroPointSevenFive {
      rateButton.tap()
      if rateButton.label.contains("0.75") {
        sawZeroPointSevenFive = true
      }
    }
    XCTAssertTrue(sawZeroPointSevenFive, "Expected 0.75× playback rate in cycle")

    // Verify CN-Region player options exposes "投诉此内容" and opens ComplaintsView.
    app.buttons["player.optionsButton"].waitAndTap()
    let complaintButton = app.buttons.containing(
      NSPredicate(format: "label CONTAINS %@", "投诉此内容")
    ).firstMatch
    complaintButton.waitAndTap()
    XCTAssertTrue(
      app.staticTexts.containing(NSPredicate(format: "label CONTAINS %@", "投诉")).firstMatch
        .waitForExistence(timeout: 5)
    )
  }

  @MainActor
  func testSettingsSubscriptionPctPrivacyExportAndFeedbackSubmissionFlow() {
    let app = UITestLauncher.launch(signedIn: true, skipOnboarding: true)

    app.buttons["home.moreButton"].waitAndTap()
    app.buttons["设置"].waitAndTap()

    // 1. Subscription page: displays remaining quota percentage only, never period total/points.
    app.buttons["settings.row.subscription"].waitAndTap()
    let pctLabel = app.staticTexts["subscription.remainingQuotaPctLabel"]
    XCTAssertTrue(pctLabel.waitForExistence(timeout: 5))
    XCTAssertTrue(pctLabel.label.contains("72%"))
    XCTAssertFalse(app.staticTexts["本期总额"].exists)
    app.buttons["返回"].firstMatch.waitAndTap()

    // 2. Privacy & Security: share diagnostics toggle + data export request flow.
    app.swipeUp()
    app.buttons["settings.row.security"].waitAndTap()
    let diagToggle = app.switches["security.shareDiagnosticsToggle"]
    XCTAssertTrue(diagToggle.waitForExistence(timeout: 5))
    app.buttons["security.exportMyDataRow"].waitAndTap()
    app.buttons["dataExport.requestButton"].waitAndTap()
    XCTAssertTrue(app.buttons["dataExport.downloadButton"].waitForExistence(timeout: 5))
    app.buttons["关闭"].firstMatch.waitAndTap()
    app.buttons["返回"].firstMatch.waitAndTap()

    // 3. Help & Feedback: copyable support code + in-app feedback submission with receipt.
    app.swipeUp()
    app.buttons["settings.row.help"].waitAndTap()
    app.buttons["help.supportCodeRow"].waitAndTap()
    app.buttons["help.feedbackRow"].waitAndTap()

    let editor = app.textViews["feedback.contentEditor"]
    editor.waitAndTap()
    editor.typeText("测试反馈内容：离线横幅与订阅百分比显示正常。")
    app.buttons["feedback.submitButton"].waitAndTap()
    let receipt = app.staticTexts["feedback.receiptLabel"]
    XCTAssertTrue(receipt.waitForExistence(timeout: 5))
    XCTAssertTrue(receipt.label.contains("fb_uitest_001"))
  }

  @MainActor
  func testOfflineBannerAndForceUpgradeBlockingOverlay() {
    // 1. Offline mode shows top service status banner on Home feed.
    let offlineApp = UITestLauncher.launch(
      signedIn: true,
      skipOnboarding: true,
      extraArguments: ["--uitest-offline"]
    )
    XCTAssertTrue(
      offlineApp.descendants(matching: .any)["home.banner.offline"].waitForExistence(timeout: 5)
    )
    offlineApp.terminate()

    // 2. Force upgrade presents non-dismissible blocking overlay with update button only.
    let forceApp = UITestLauncher.launch(
      signedIn: true,
      skipOnboarding: true,
      extraArguments: ["--uitest-force-upgrade"]
    )
    let updateButton = forceApp.buttons["forceUpgrade.updateButton"]
    XCTAssertTrue(updateButton.waitForExistence(timeout: 5))
    XCTAssertFalse(forceApp.buttons["home.addButton"].isHittable)
  }
}
