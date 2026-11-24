import Foundation
import SharedKit
import Testing
import os

@testable import PostCommentsReader

private final class SpyClipboard: ClipboardReading, Sendable {
  private let reads = OSAllocatedUnfairLockBox()
  var readCount: Int { reads.value }
  func readText() -> String? {
    reads.increment()
    return "https://example.com/t/1"
  }
}

private final class OSAllocatedUnfairLockBox: Sendable {
  private let state = OSAllocatedUnfairLock(initialState: 0)
  var value: Int { state.withLock { $0 } }
  func increment() { state.withLock { $0 += 1 } }
}

private actor FakeCapturer: PostCapturing {
  var result: Result<PostCaptureEntry, LinkRejection>
  private(set) var submitted: [(URL, LinkOrigin)] = []
  private var continuation: AsyncStream<[PostCaptureEntry]>.Continuation?

  init(result: Result<PostCaptureEntry, LinkRejection>) { self.result = result }

  func submitLink(_ url: URL, origin: LinkOrigin) async throws(LinkRejection) -> PostCaptureEntry {
    submitted.append((url, origin))
    return try result.get()
  }
  func push(_ entries: [PostCaptureEntry]) { continuation?.yield(entries) }
  func register(_ c: AsyncStream<[PostCaptureEntry]>.Continuation) { continuation = c }
  func currentCaptures() async -> [PostCaptureEntry] { [] }
  nonisolated func captureUpdates() -> AsyncStream<[PostCaptureEntry]> {
    let (stream, c) = AsyncStream<[PostCaptureEntry]>.makeStream()
    Task { await self.register(c) }
    return stream
  }
  func resumeAfterSiteLogin(domain: String) async {}
  func abandon(captureId: String) async {}
  func setForegroundScreenActive(_ isActive: Bool) async {}
  func setBackgroundAudioPlaybackActive(_ isActive: Bool) async {}
  func handleDidEnterBackground() async {}
}

private actor SpyQueue: PlaybackQueueManaging {
  private(set) var appended: [String] = []
  func appendToQueue(postId: String) async { appended.append(postId) }
  func queue() async -> [PostCardModel] { [] }
  nonisolated func queueUpdates() -> AsyncStream<[PostCardModel]> { AsyncStream { $0.finish() } }
  func insertNext(postId: String) async {}
  func removeFromQueue(postId: String) async {}
  func moveInQueue(postId: String, toIndex: Int) async {}
}

@MainActor
struct AddLinkViewModelTests {
  private let entry = PostCaptureEntry(
    id: "c1", sourceDomain: "example.com", title: "T", status: .fetching)

  private func make(_ result: Result<PostCaptureEntry, LinkRejection>)
    -> (AddLinkViewModel, SpyClipboard, FakeCapturer, SpyQueue)
  {
    let clipboard = SpyClipboard()
    let capturer = FakeCapturer(result: result)
    let queue = SpyQueue()
    return (
      AddLinkViewModel(capturer: capturer, queue: queue, clipboard: clipboard), clipboard, capturer,
      queue
    )
  }

  @Test func `Clipboard read only after paste button`() {
    let (model, clipboard, _, _) = make(.success(entry))
    #expect(clipboard.readCount == 0)
    model.pasteFromClipboard()
    #expect(clipboard.readCount == 1)
    #expect(model.input == "https://example.com/t/1")
  }

  @Test func `Invalid link never reaches capture`() async {
    let (model, _, capturer, _) = make(.success(entry))
    model.input = "not a link"
    await model.submit()
    #expect(model.phase == .invalid(AddLinkCopy.invalidLink))
    let submitted = await capturer.submitted
    #expect(submitted.isEmpty)
  }

  @Test func `Rejection and failure and ready paths`() async {
    let (blocked, _, _, _) = make(.failure(.blockedAddress))
    blocked.input = "https://10.0.0.1/x"
    await blocked.submit()
    #expect(blocked.phase == .invalid(AddLinkCopy.blockedAddress))

    let (model, _, capturer, queue) = make(.success(entry))
    model.input = "https://example.com/t/1"
    await model.submit()
    #expect(model.phase == .capturing(entry))
    try? await Task.sleep(nanoseconds: 50_000_000)
    let failed = PostCaptureEntry(
      id: "c1", sourceDomain: "example.com", title: nil, status: .failed(.fetchFailed))
    await capturer.push([failed])
    try? await Task.sleep(nanoseconds: 50_000_000)
    #expect(model.phase == .failed(AddLinkCopy.fetchFailed))

    let (okModel, _, okCapturer, okQueue) = make(.success(entry))
    okModel.input = "https://example.com/t/1"
    await okModel.submit()
    try? await Task.sleep(nanoseconds: 50_000_000)
    let ready = PostCaptureEntry(
      id: "c1", sourceDomain: "example.com", title: "标题", status: .ready(postId: "p1"))
    await okCapturer.push([ready])
    try? await Task.sleep(nanoseconds: 50_000_000)
    #expect(okModel.phase == .ready(ready, postId: "p1"))
    await okModel.confirmAdd()
    let appended = await okQueue.appended
    #expect(appended == ["p1"])
    _ = (queue, capturer)
  }

  @Test func `Site login status is visible not silent`() async {
    let waiting = PostCaptureEntry(
      id: "c1", sourceDomain: "a.com", title: nil, status: .awaitingSiteLogin(domain: "a.com"))
    let (model, _, _, _) = make(.success(waiting))
    model.input = "https://a.com/1"
    await model.submit()
    #expect(model.phase == .awaitingUser(AddLinkCopy.awaitingSiteLogin))
  }

  @Test func `Messages never contain the link`() async {
    let (model, _, _, _) = make(.failure(.invalidLink))
    model.input = "https://secret.example.com/path?token=abc"
    await model.submit()
    if case .invalid(let text) = model.phase {
      #expect(!text.contains("secret.example.com"))
      #expect(!text.contains("token"))
    } else {
      Issue.record("expected invalid phase")
    }
    for text in AddLinkCopy.allStrings { #expect(!text.contains("http")) }
  }

  @Test func `Editing input clears stale failure and reset clears form`() async {
    let (model, _, _, _) = make(.failure(.blockedAddress))
    model.input = "not-a-valid-url"
    await model.submit()
    #expect(model.failureMessage == AddLinkCopy.invalidLink)

    model.input = "https://news.ycombinator.com/item?id=1"
    #expect(model.phase == .idle)
    #expect(model.failureMessage == nil)

    model.reset()
    #expect(model.input.isEmpty)
    #expect(model.phase == .idle)
  }
}

@MainActor
struct ShareIntentCoordinatorTests {
  private let url = URL(string: "https://example.com/t/1")!

  private func make() -> (ShareIntentCoordinator, ProcessedBox, InMemoryPendingShareIntentStore) {
    let store = InMemoryPendingShareIntentStore()
    let box = ProcessedBox()
    let coordinator = ShareIntentCoordinator(
      store: store, epochMsProvider: { 1_000 }, process: { url in await box.add(url) })
    return (coordinator, box, store)
  }

  @Test func `Nothing queued before sign in`() async {
    let (coordinator, box, _) = make()
    await coordinator.phaseDidChange(.signedOut)
    await coordinator.receive(url: url)
    let urls = await box.urls
    #expect(urls.isEmpty)
  }

  @Test func `Processed only after sign in`() async {
    let (coordinator, box, _) = make()
    await coordinator.receive(url: url)
    await coordinator.phaseDidChange(
      .signedIn(AccountSummary(displayName: "t", homeRegion: .cnRegion, tier: .free)))
    let urls = await box.urls
    #expect(urls == [url])
  }

  @Test func `Abandoned sign in leaves nothing`() async {
    let (coordinator, box, store) = make()
    await coordinator.receive(url: url)
    await coordinator.signInAbandoned()
    let leftover = await store.resolveAfterSignIn(nowEpochMs: 1_000)
    #expect(leftover == nil)
    let urls = await box.urls
    #expect(urls.isEmpty)
  }

  @Test func `Expired intent is dropped`() async {
    let store = InMemoryPendingShareIntentStore()
    await store.holdUntilSignedIn(PendingShareIntent(url: url, receivedAtEpochMs: 0))
    let resolved = await store.resolveAfterSignIn(
      nowEpochMs: Int64(InMemoryPendingShareIntentStore.timeToLiveSec) * 1_000)
    #expect(resolved == nil)
  }
}

actor ProcessedBox {
  private(set) var urls: [URL] = []
  func add(_ url: URL) { urls.append(url) }
}
