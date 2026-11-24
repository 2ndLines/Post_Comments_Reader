import Combine
import SharedKit
import XCTest

@testable import PostCommentsReader

private actor RecordingCapturer: PostCapturing {
  private(set) var calls: [String] = []
  func submitLink(_ url: URL, origin: LinkOrigin) async throws(LinkRejection) -> PostCaptureEntry {
    PostCaptureEntry(id: "c", sourceDomain: "a.com", title: nil, status: .queued)
  }
  func currentCaptures() async -> [PostCaptureEntry] { [] }
  nonisolated func captureUpdates() -> AsyncStream<[PostCaptureEntry]> {
    AsyncStream { $0.finish() }
  }
  func resumeAfterSiteLogin(domain: String) async { calls.append("resume:\(domain)") }
  func abandon(captureId: String) async { calls.append("abandon:\(captureId)") }
  func setForegroundScreenActive(_ isActive: Bool) async { calls.append("foreground:\(isActive)") }
  func setBackgroundAudioPlaybackActive(_ isActive: Bool) async {
    calls.append("bgAudio:\(isActive)")
  }
  func handleDidEnterBackground() async { calls.append("background") }
}

private actor RecordingQueue: PlaybackQueueManaging {
  private(set) var appended: [String] = []
  func appendToQueue(postId: String) async { appended.append(postId) }
  func queue() async -> [PostCardModel] { [] }
  nonisolated func queueUpdates() -> AsyncStream<[PostCardModel]> { AsyncStream { $0.finish() } }
  func insertNext(postId: String) async {}
  func removeFromQueue(postId: String) async {}
  func moveInQueue(postId: String, toIndex: Int) async {}
}

@MainActor
final class SiteGatedCaptureTests: XCTestCase {
  private func make() -> (SiteGatedCaptureCoordinator, RecordingCapturer, RecordingQueue) {
    let capturer = RecordingCapturer()
    let queue = RecordingQueue()
    return (SiteGatedCaptureCoordinator(capturer: capturer, queue: queue), capturer, queue)
  }

  private func waiting(_ id: String = "c1", domain: String = "a.com") -> PostCaptureEntry {
    PostCaptureEntry(
      id: id, sourceDomain: domain, title: nil, status: .awaitingSiteLogin(domain: domain))
  }

  func testLoginAsksOncePerSiteThenResumesAndQueuesWithoutReAdding() async {
    let (coordinator, capturer, queue) = make()
    var asked: [String] = []
    coordinator.onNeedsSiteLogin = { asked.append($0) }
    await coordinator.handle([waiting("c1"), waiting("c2")])
    XCTAssertEqual(asked, ["a.com"])
    await coordinator.siteLoginStored(domain: "a.com")
    var calls = await capturer.calls
    XCTAssertEqual(calls, ["resume:a.com"])
    let ready = PostCaptureEntry(
      id: "c1", sourceDomain: "a.com", title: "t", status: .ready(postId: "p1"))
    await coordinator.handle([ready])
    var appended = await queue.appended
    XCTAssertEqual(appended, ["p1"])
    await coordinator.handle([ready])
    appended = await queue.appended
    XCTAssertEqual(appended, ["p1"])
    calls = await capturer.calls
    XCTAssertFalse(calls.contains { $0.hasPrefix("abandon") })
  }

  func testAbandonedLoginQueuesNothingAndCanAskAgain() async {
    let (coordinator, capturer, queue) = make()
    var asked = 0
    coordinator.onNeedsSiteLogin = { _ in asked += 1 }
    await coordinator.handle([waiting()])
    coordinator.siteLoginAbandoned(domain: "a.com")
    let readyWithoutLogin = PostCaptureEntry(
      id: "c1", sourceDomain: "a.com", title: nil, status: .ready(postId: "p1"))
    await coordinator.handle([readyWithoutLogin])
    let appended = await queue.appended
    let calls = await capturer.calls
    XCTAssertTrue(appended.isEmpty)
    XCTAssertTrue(calls.isEmpty)
    await coordinator.handle([waiting()])
    XCTAssertEqual(asked, 2)
  }

  func testForegroundAndBackgroundSignalsReachCapture() async {
    let (coordinator, capturer, _) = make()
    await coordinator.foregroundScreenChanged(isActive: true)
    await coordinator.foregroundScreenChanged(isActive: false)
    await coordinator.backgroundAudioChanged(isPlaying: true)
    let calls = await capturer.calls
    XCTAssertEqual(calls, ["foreground:true", "foreground:false", "background", "bgAudio:true"])
  }

  func testBrowserClosedWithoutLoginReportsAbandon() async {
    let model = InAppBrowserModel(
      siteSessions: KeychainSiteSessionManager(keychain: InMemoryKeychainVault()),
      epochMsProvider: { 0 }, makeEngine: { StubEngine() })
    var abandoned: [String] = []
    model.onSiteLoginAbandoned = { abandoned.append($0) }
    await model.open(.siteLogin(domain: "a.com", url: URL(string: "https://a.com/")!))
    await model.close()
    XCTAssertEqual(abandoned, ["a.com"])
    await model.open(.originalPost(URL(string: "https://a.com/")!))
    await model.close()
    XCTAssertEqual(abandoned, ["a.com"])
  }

  /// The UI layer reaches capture only through the protocol, never the ingest module.
  func testFeaturesDoNotImportIngestKit() throws {
    let root = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("App/Features")
    let files = try XCTUnwrap(
      FileManager.default.enumerator(at: root, includingPropertiesForKeys: nil))
    var scanned = 0
    for case let url as URL in files where url.pathExtension == "swift" {
      let source = try String(contentsOf: url, encoding: .utf8)
      for banned in ["import IngestKit", "import ShareExtensionCore", "HTTPCookiePayload"] {
        XCTAssertFalse(source.contains(banned), "\(url.lastPathComponent) has \(banned)")
      }
      scanned += 1
    }
    XCTAssertGreaterThan(scanned, 10)
  }
}

@MainActor
private final class StubEngine: BrowserEngine {
  let hostedView = UIView()
  var onFinish: (() -> Void)?
  var onFail: (() -> Void)?
  func load(_ url: URL) {}
  func cookies(forDomain domain: String) async -> [SiteCookie] { [] }
  func teardown() async {}
}

@MainActor
final class BackgroundCaptureSignalTests: XCTestCase {
  func testPlaybackStateIsForwardedOnlyOnChange() async throws {
    let capturer = RecordingCapturerForBackground()
    let coordinator = SiteGatedCaptureCoordinator(capturer: capturer, queue: BackgroundQueue())
    let subject = PassthroughSubject<Bool, Never>()
    coordinator.observePlayback(isPlaying: subject.eraseToAnyPublisher())
    subject.send(true)
    subject.send(true)
    subject.send(false)
    try await Task.sleep(nanoseconds: 100_000_000)
    let calls = await capturer.calls
    XCTAssertEqual(calls, ["bgAudio:true", "bgAudio:false"])
  }

  func testNoWebEngineIsCreatedByBackgroundSignals() async {
    var created = 0
    let model = InAppBrowserModel(
      siteSessions: KeychainSiteSessionManager(keychain: InMemoryKeychainVault()),
      epochMsProvider: { 0 },
      makeEngine: {
        created += 1
        return NeverEngine()
      })
    await model.handleDidEnterBackground()
    let coordinator = SiteGatedCaptureCoordinator(
      capturer: RecordingCapturerForBackground(), queue: BackgroundQueue())
    await coordinator.foregroundScreenChanged(isActive: false)
    XCTAssertEqual(created, 0)
  }
}

private actor RecordingCapturerForBackground: PostCapturing {
  private(set) var calls: [String] = []
  func submitLink(_ url: URL, origin: LinkOrigin) async throws(LinkRejection) -> PostCaptureEntry {
    throw .invalidLink
  }
  func currentCaptures() async -> [PostCaptureEntry] { [] }
  nonisolated func captureUpdates() -> AsyncStream<[PostCaptureEntry]> {
    AsyncStream { $0.finish() }
  }
  func resumeAfterSiteLogin(domain: String) async {}
  func abandon(captureId: String) async {}
  func setForegroundScreenActive(_ isActive: Bool) async {}
  func setBackgroundAudioPlaybackActive(_ isActive: Bool) async {
    calls.append("bgAudio:\(isActive)")
  }
  func handleDidEnterBackground() async {}
}

private actor BackgroundQueue: PlaybackQueueManaging {
  func queue() async -> [PostCardModel] { [] }
  nonisolated func queueUpdates() -> AsyncStream<[PostCardModel]> { AsyncStream { $0.finish() } }
  func appendToQueue(postId: String) async {}
  func insertNext(postId: String) async {}
  func removeFromQueue(postId: String) async {}
  func moveInQueue(postId: String, toIndex: Int) async {}
}

@MainActor
private final class NeverEngine: BrowserEngine {
  let hostedView = UIView()
  var onFinish: (() -> Void)?
  var onFail: (() -> Void)?
  func load(_ url: URL) {}
  func cookies(forDomain domain: String) async -> [SiteCookie] { [] }
  func teardown() async {}
}
