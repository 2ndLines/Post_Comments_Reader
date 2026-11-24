import Darwin
import Foundation
import SwiftUI
import Testing

@testable import PostCommentsReader

struct ShareOverlayTests {
  @Test func `Signed out does not process link and guides to sign in`() {
    let plan = ShareOverlayPolicy.plan(isSignedIn: false)
    #expect(!plan.shouldProcessLink)
    #expect(plan.initialState == .needsSignIn)
    #expect(plan.initialState.openButtonTitle == "打开 App 登录")
  }

  @Test func `Signed in processes and maps outcomes`() {
    let plan = ShareOverlayPolicy.plan(isSignedIn: true)
    #expect(plan.shouldProcessLink)
    #expect(ShareOverlayPolicy.state(after: .accepted) == .received)
    #expect(ShareOverlayPolicy.state(after: .needsAuthorization) == .needsAppAuthorization)
    #expect(ShareOverlayPolicy.state(after: .failed) == .needsAppAuthorization)
  }

  @Test func `Marker file round trip and missing container`() throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let marker = FileSignInMarker(directory: dir)
    #expect(!marker.isSignedIn())
    marker.write(isSignedIn: true)
    #expect(marker.isSignedIn())
    marker.write(isSignedIn: false)
    #expect(!marker.isSignedIn())
    #expect(!(FileSignInMarker(directory: nil).isSignedIn()))
  }

  @Test func `Copy is closed and free of link text`() {
    for state in ShareOverlayState.allCases {
      #expect(!state.message.contains("http"))
      #expect(!state.message.isEmpty)
    }
  }

  /// Extension sources must not pull in a web engine, OCR or SQLite, and the overlay must not touch Keychain.
  @Test func `Extension sources static scan`() throws {
    let root = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("ShareExtension")
    let files = try #require(
      FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
    var scanned = 0
    for case let url as URL in files where url.pathExtension == "swift" {
      let source = try String(contentsOf: url, encoding: .utf8)
      for banned in ["import WebKit", "import Vision", "import SQLite3", "import SQLCipher"] {
        #expect(!source.contains(banned), "\(url.lastPathComponent) has \(banned)")
      }
      if url.path.contains("/UI/") {
        for banned in ["SecItem", "Keychain", "sqlite"] {
          #expect(!source.contains(banned), "\(url.lastPathComponent) has \(banned)")
        }
      }
      scanned += 1
    }
    #expect(scanned > 0)
  }

  @MainActor
  @Test func `Overlay rendering stays within memory budget`() {
    let budgetBytes: UInt64 = 15 * 1_024 * 1_024
    let before = Self.footprintBytes()
    for state in ShareOverlayState.allCases {
      let host = UIHostingController(rootView: ShareOverlayView(state: state, onOpenApp: {}))
      host.loadViewIfNeeded()
      host.view.layoutIfNeeded()
    }
    let after = Self.footprintBytes()
    #expect((after > before ? after - before : 0) < budgetBytes)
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
