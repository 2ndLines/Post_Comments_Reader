import Darwin
import Foundation
import ShareExtensionCore
import SharedKit
import SwiftUI
import Testing
import UIKit

@testable import PostCommentsReader

struct ShareOverlayTests {
  @Test func `Signed out does not process link and guides to sign in`() {
    let plan = ShareOverlayPolicy.plan(isSignedIn: false)
    #expect(!plan.shouldProcessLink)
    #expect(plan.initialState == .needsSignIn)
    #expect(plan.initialState.message.contains("请先打开 App 登录，登录后会自动加入播放列表"))
    #expect(plan.initialState.dismissButtonTitle == "取消")
  }

  @Test func `Signed in processes and maps outcomes`() {
    let plan = ShareOverlayPolicy.plan(isSignedIn: true)
    #expect(plan.shouldProcessLink)
    #expect(ShareOverlayPolicy.state(after: .accepted) == .received)
    #expect(ShareOverlayPolicy.state(after: .alreadyQueued) == .alreadyQueued)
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

  @MainActor
  @Test func `ShareOverlay has no open host app button`() throws {
    let root = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("ShareExtension")
    let filesToScan = [
      root.appendingPathComponent("UI/ShareOverlayView.swift"),
      root.appendingPathComponent("UI/ShareOverlayModel.swift"),
      root.appendingPathComponent("ShareExtensionEntrypoint.swift"),
    ]
    for fileURL in filesToScan {
      let source = try String(contentsOf: fileURL, encoding: .utf8)
      for banned in ["一键唤起", "立即收听", "openButtonTitle", "onOpenApp", "extensionContext.open"] {
        #expect(!source.contains(banned), "\(fileURL.lastPathComponent) contains \(banned)")
      }
    }
    #expect(ShareOverlayState.needsAppAuthorization.message.contains("打开 App 后自动开始"))
    #expect(ShareOverlayState.needsSignIn.message.contains("请先打开 App 登录，登录后会自动加入播放列表"))
    for state in ShareOverlayState.allCases {
      let host = UIHostingController(rootView: ShareOverlayView(state: state, onDismiss: {}))
      host.loadViewIfNeeded()
      host.view.layoutIfNeeded()
      let buttonCount = Self.countUIButtons(in: host.view)
      #expect(buttonCount <= 1)
    }
  }

  @Test func `Already queued URL shows duplicate prompt without requeue`() throws {
    let inboxDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_queued_index_\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: inboxDir) }

    let index = SharedQueuedURLIndex(directory: inboxDir)
    let firstURL = try #require(URL(string: "https://www.reddit.com/r/swift/comments/abc123/test"))
    let canonicalDuplicate = try #require(
      URL(string: "https://WWW.REDDIT.COM/r/swift/comments/abc123/test/#top"))
    let secondURL = try #require(URL(string: "https://news.ycombinator.com/item?id=42"))

    #expect(!index.contains(firstURL))
    index.recordInboxURL(firstURL)
    #expect(index.contains(firstURL))
    #expect(index.contains(canonicalDuplicate))
    #expect(!index.contains(secondURL))

    let duplicateState = ShareOverlayPolicy.state(after: .alreadyQueued)
    #expect(duplicateState == .alreadyQueued)
    #expect(duplicateState.title == "已在播放列表中")
    #expect(duplicateState.message == "该链接已在你的播放列表中。")

    index.syncPlaylistURLs([secondURL], clearInbox: true)
    #expect(!index.contains(firstURL))
    #expect(index.contains(secondURL))
  }

  @MainActor
  @Test func `Pending share intent survives app restart and drops on abandoned login`() async throws
  {
    let dir = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_pending_intent_\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: dir) }

    let url = try #require(URL(string: "https://example.com/posts/cold-start"))
    // Simulate ShareExtension process persisting intent while signed out.
    SharedPendingShareIntentStorage(directory: dir).save(url: url, receivedAtEpochMs: 1_000)

    // Simulate cold start of Main App in a new store instance.
    let processedBox = PendingIntentBox()
    let storeAfterRestart = AppGroupPendingShareIntentStore(directory: dir)
    let coordinator = ShareIntentCoordinator(
      store: storeAfterRestart,
      epochMsProvider: { 2_000 },
      process: { receivedURL in await processedBox.append(receivedURL) }
    )
    await coordinator.phaseDidChange(.signedOut)
    #expect(await processedBox.urls.isEmpty)
    #expect(SharedPendingShareIntentStorage(directory: dir).load()?.url == url)

    // Completing sign-in processes once and deletes the persisted file.
    await coordinator.phaseDidChange(
      .signedIn(AccountSummary(displayName: "u", homeRegion: .cnRegion, tier: .free)))
    #expect(await processedBox.urls == [url])
    #expect(SharedPendingShareIntentStorage(directory: dir).load() == nil)

    // Second cold start / sign-in must not replay consumed intent.
    let replayStore = AppGroupPendingShareIntentStore(directory: dir)
    #expect(await replayStore.resolveAfterSignIn(nowEpochMs: 3_000) == nil)

    // Abandoned login deletes persisted intent so subsequent sign-in does not queue it.
    let abandonedURL = try #require(URL(string: "https://example.com/posts/abandoned"))
    SharedPendingShareIntentStorage(directory: dir).save(
      url: abandonedURL, receivedAtEpochMs: 4_000)
    let abandonBox = PendingIntentBox()
    let abandonCoordinator = ShareIntentCoordinator(
      store: AppGroupPendingShareIntentStore(directory: dir),
      epochMsProvider: { 5_000 },
      process: { receivedURL in await abandonBox.append(receivedURL) }
    )
    await abandonCoordinator.signInAbandoned()
    #expect(SharedPendingShareIntentStorage(directory: dir).load() == nil)
    await abandonCoordinator.phaseDidChange(
      .signedIn(AccountSummary(displayName: "u", homeRegion: .cnRegion, tier: .free)))
    #expect(await abandonBox.urls.isEmpty)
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
      let host = UIHostingController(rootView: ShareOverlayView(state: state))
      host.loadViewIfNeeded()
      host.view.layoutIfNeeded()
    }
    let after = Self.footprintBytes()
    #expect((after > before ? after - before : 0) < budgetBytes)
  }

  private static func countUIButtons(in view: UIView) -> Int {
    let selfCount = view is UIButton ? 1 : 0
    return selfCount + view.subviews.reduce(0) { $0 + countUIButtons(in: $1) }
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

private actor PendingIntentBox {
  private(set) var urls: [URL] = []
  func append(_ url: URL) { urls.append(url) }
}
