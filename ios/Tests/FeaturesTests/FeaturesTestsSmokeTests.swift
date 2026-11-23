import SharedKit
import XCTest

/// Placeholder so the interface test target builds and runs; real view-model tests arrive with the UI tickets.
final class FeaturesTestsSmokeTests: XCTestCase {
  func testPresentationProtocolsAreVisibleToFeatureTests() {
    XCTAssertFalse(AuthPhase.signedOut.isSignedIn)
  }
}
