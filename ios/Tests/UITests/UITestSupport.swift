import XCTest

@MainActor
enum UITestLauncher {
  static func launch(
    signedIn: Bool,
    skipOnboarding: Bool = true,
    extraArguments: [String] = []
  ) -> XCUIApplication {
    let app = XCUIApplication()
    var arguments = ["--uitest"]
    if signedIn {
      arguments.append("--uitest-signed-in")
    }
    if skipOnboarding {
      arguments.append("--uitest-skip-onboarding")
    }
    arguments.append(contentsOf: extraArguments)
    app.launchArguments = arguments
    app.launch()
    return app
  }
}

extension XCUIElement {
  @MainActor
  func waitAndTap(timeoutSec: TimeInterval = 5, file: StaticString = #filePath, line: UInt = #line)
  {
    XCTAssertTrue(
      waitForExistence(timeout: timeoutSec),
      "Expected element to exist before tapping: \(description)",
      file: file,
      line: line
    )
    tap()
  }
}
