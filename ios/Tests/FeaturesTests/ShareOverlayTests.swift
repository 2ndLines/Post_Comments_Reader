import Darwin
import SwiftUI
import XCTest

@testable import PostCommentsReader

final class ShareOverlayTests: XCTestCase {
  func testSignedOutDoesNotProcessLinkAndGuidesToSignIn() {
    let plan = ShareOverlayPolicy.plan(isSignedIn: false)
    XCTAssertFalse(plan.shouldProcessLink)
    XCTAssertEqual(plan.initialState, .needsSignIn)
    XCTAssertEqual(plan.initialState.openButtonTitle, "打开 App 登录")
  }

  func testSignedInProcessesAndMapsOutcomes() {
    let plan = ShareOverlayPolicy.plan(isSignedIn: true)
    XCTAssertTrue(plan.shouldProcessLink)
    XCTAssertEqual(ShareOverlayPolicy.state(after: .accepted), .received)
    XCTAssertEqual(ShareOverlayPolicy.state(after: .needsAuthorization), .needsAppAuthorization)
    XCTAssertEqual(ShareOverlayPolicy.state(after: .failed), .needsAppAuthorization)
  }

  func testMarkerFileRoundTripAndMissingContainer() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let marker = FileSignInMarker(directory: dir)
    XCTAssertFalse(marker.isSignedIn())
    marker.write(isSignedIn: true)
    XCTAssertTrue(marker.isSignedIn())
    marker.write(isSignedIn: false)
    XCTAssertFalse(marker.isSignedIn())
    XCTAssertFalse(FileSignInMarker(directory: nil).isSignedIn())
  }

  func testCopyIsClosedAndFreeOfLinkText() {
    for state in ShareOverlayState.allCases {
      XCTAssertFalse(state.message.contains("http"))
      XCTAssertFalse(state.message.isEmpty)
    }
  }

  /// Extension sources must not pull in a web engine, OCR or SQLite, and the overlay must not touch Keychain.
  func testExtensionSourcesStaticScan() throws {
    let root = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("ShareExtension")
    let files = try XCTUnwrap(
      FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
    var scanned = 0
    for case let url as URL in files where url.pathExtension == "swift" {
      let source = try String(contentsOf: url, encoding: .utf8)
      for banned in ["import WebKit", "import Vision", "import SQLite3", "import SQLCipher"] {
        XCTAssertFalse(source.contains(banned), "\(url.lastPathComponent) has \(banned)")
      }
      if url.path.contains("/UI/") {
        for banned in ["SecItem", "Keychain", "sqlite"] {
          XCTAssertFalse(source.contains(banned), "\(url.lastPathComponent) has \(banned)")
        }
      }
      scanned += 1
    }
    XCTAssertGreaterThan(scanned, 0)
  }

  @MainActor
  func testOverlayRenderingStaysWithinMemoryBudget() {
    let budgetBytes: UInt64 = 15 * 1_024 * 1_024
    let before = Self.footprintBytes()
    for state in ShareOverlayState.allCases {
      let host = UIHostingController(rootView: ShareOverlayView(state: state, onOpenApp: {}))
      host.loadViewIfNeeded()
      host.view.layoutIfNeeded()
    }
    let after = Self.footprintBytes()
    XCTAssertLessThan(after > before ? after - before : 0, budgetBytes)
  }

  private static func footprintBytes() -> UInt64 {
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(
      MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
    let result = withUnsafeMutablePointer(to: &info) {
      $0.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
      }
    }
    return result == KERN_SUCCESS ? UInt64(info.phys_footprint) : 0
  }
}
