import IngestKit
import SharedKit
import XCTest

final class IngestKitBaselineTests: XCTestCase {
  func testIngestModuleBaselineVersionMatchesContracts() {
    XCTAssertEqual(IngestKitModule.moduleVersion, "2.6.0")
  }
}
