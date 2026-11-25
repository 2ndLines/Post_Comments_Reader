import XCTest

final class OnboardingAndSignInUITests: XCTestCase {
  override func setUpWithError() throws {
    continueAfterFailure = false
  }

  @MainActor
  func testOnboardingSwipeGesturesAndEmailCodeSignInFlow() {
    let app = UITestLauncher.launch(signedIn: false, skipOnboarding: false)

    let introTitle = app.staticTexts["intro.title"]
    XCTAssertTrue(introTitle.waitForExistence(timeout: 5))
    let firstPageTitle = introTitle.label

    // Real horizontal swipe gestures across onboarding pages (forward, backward, then forward to end).
    app.swipeLeft()
    XCTAssertTrue(introTitle.waitForExistence(timeout: 3))
    let secondPageTitle = introTitle.label
    XCTAssertNotEqual(secondPageTitle, firstPageTitle)

    app.swipeRight()
    XCTAssertEqual(introTitle.label, firstPageTitle)

    app.swipeLeft()
    app.swipeLeft()
    XCTAssertNotEqual(introTitle.label, secondPageTitle)

    app.buttons["intro.nextButton"].waitAndTap()

    // Enter email sign-in flow from Welcome screen.
    app.buttons["welcome.emailButton"].waitAndTap()

    let emailField = app.textFields["signin.emailField"]
    emailField.waitAndTap()
    emailField.typeText("uitest@example.com")

    app.buttons["signin.sendCodeButton"].waitAndTap()

    // Real tap and numeric input into the hidden-field 6-digit CodeSlotsView.
    let codeField = app.textFields["signin.codeField"]
    XCTAssertTrue(codeField.waitForExistence(timeout: 5))
    codeField.tap()
    codeField.typeText("123456")

    let confirmButton = app.buttons["signin.confirmButton"]
    XCTAssertTrue(confirmButton.waitForExistence(timeout: 3))
    confirmButton.tap()

    // Verify arrival on Home screen.
    XCTAssertTrue(app.buttons["home.tab.recommended"].waitForExistence(timeout: 6))
    XCTAssertTrue(app.buttons["home.addButton"].exists)
  }
}
