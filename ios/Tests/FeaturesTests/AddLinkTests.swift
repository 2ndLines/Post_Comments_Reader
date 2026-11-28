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
  private(set) var items: [PostCardModel]
  private(set) var appended: [String] = []

  init(initialItems: [PostCardModel] = []) {
    self.items = initialItems
  }

  func appendToQueue(postId: String) async {
    appended.append(postId)
    guard !items.contains(where: { $0.postId == postId }) else { return }
    items.append(Self.stubCard(postId: postId))
  }

  func queue() async -> [PostCardModel] { items }
  nonisolated func queueUpdates() -> AsyncStream<[PostCardModel]> { AsyncStream { $0.finish() } }

  func insertNext(postId: String) async {
    items.removeAll { $0.postId == postId }
    items.insert(Self.stubCard(postId: postId), at: 0)
  }

  func removeFromQueue(postId: String) async { items.removeAll { $0.postId == postId } }

  func moveInQueue(postId: String, toIndex: Int) async {
    guard let from = items.firstIndex(where: { $0.postId == postId }) else { return }
    let card = items.remove(at: from)
    items.insert(card, at: min(max(0, toIndex), items.count))
  }

  private static func stubCard(postId: String) -> PostCardModel {
    PostCardModel(
      postId: postId, title: postId, sourceDomain: "example.com", excerpt: nil,
      mediaKind: .none, isSample: false, isFavorite: false)
  }
}

private final class StubCameraAuthorizer: CameraAuthorizing, Sendable {
  private struct State: Sendable {
    var status: CameraPermissionState
    var granted: Bool
    var requestCount = 0
  }

  private let lock: OSAllocatedUnfairLock<State>

  init(status: CameraPermissionState, granted: Bool) {
    self.lock = OSAllocatedUnfairLock(initialState: State(status: status, granted: granted))
  }

  var requestCount: Int { lock.withLock { $0.requestCount } }

  func authorizationStatus() -> CameraPermissionState {
    lock.withLock { $0.status }
  }

  func requestAccess() async -> Bool {
    lock.withLock { state in
      state.requestCount += 1
      state.status = state.granted ? .authorized : .denied
      return state.granted
    }
  }
}

@MainActor
private final class SpyTorchController: TorchControlling {
  var hasTorch: Bool
  private(set) var isTorchOn = false
  private(set) var setCalls: [Bool] = []

  init(hasTorch: Bool = true) { self.hasTorch = hasTorch }

  func setTorch(enabled: Bool) -> Bool {
    guard hasTorch else { return false }
    setCalls.append(enabled)
    isTorchOn = enabled
    return true
  }
}

private actor InMemoryAddLinkKeychain: KeychainStoring {
  private var secrets: [String: Data] = [:]
  func saveSecret(_ data: Data, accountKey: String) async throws(StorageSecurityError) {
    secrets[accountKey] = data
  }
  func loadSecret(accountKey: String) async throws(StorageSecurityError) -> Data? {
    secrets[accountKey]
  }
  func deleteSecret(accountKey: String) async throws(StorageSecurityError) {
    secrets.removeValue(forKey: accountKey)
  }
  func wipeAllSecrets() async throws(StorageSecurityError) { secrets.removeAll() }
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

  @Test func `confirmAdd playNext inserts after current without starting playback`()
    async throws
  {
    let cards = ["p_prev", "p_curr", "p_tail"].map { id in
      PostCardModel(
        postId: id, title: id, sourceDomain: "example.com", excerpt: nil, mediaKind: .none,
        isSample: false, isFavorite: false)
    }
    let ready = PostCaptureEntry(
      id: "c_next", sourceDomain: "example.com", title: "新帖", status: .ready(postId: "p_new"))
    let queue = SpyQueue(initialItems: cards)
    let model = AddLinkViewModel(
      capturer: FakeCapturer(result: .success(ready)), queue: queue, clipboard: SpyClipboard(),
      currentPlayingPostId: { "p_curr" })
    var played: [String] = []
    model.onPlayNow = { played.append($0) }

    model.input = "https://example.com/new"
    await model.submit()
    let didConfirm = await model.confirmAdd(action: .playNext)
    #expect(didConfirm)
    let order = await queue.queue().map(\.postId)
    #expect(order == ["p_prev", "p_curr", "p_new", "p_tail"])
    #expect(played.isEmpty)
  }

  @Test func `confirmAdd playNow inserts at current and shifts interrupted post next`()
    async throws
  {
    let cards = ["p_prev", "p_curr", "p_tail"].map { id in
      PostCardModel(
        postId: id, title: id, sourceDomain: "example.com", excerpt: nil, mediaKind: .none,
        isSample: false, isFavorite: false)
    }
    let ready = PostCaptureEntry(
      id: "c_now", sourceDomain: "example.com", title: "新帖", status: .ready(postId: "p_new"))
    let queue = SpyQueue(initialItems: cards)
    let model = AddLinkViewModel(
      capturer: FakeCapturer(result: .success(ready)), queue: queue, clipboard: SpyClipboard(),
      currentPlayingPostId: { "p_curr" })
    var played: [String] = []
    model.onPlayNow = { played.append($0) }

    model.input = "https://example.com/now"
    await model.submit()
    let didConfirm = await model.confirmAdd(action: .playNow)
    #expect(didConfirm)
    let order = await queue.queue().map(\.postId)
    #expect(order == ["p_prev", "p_new", "p_curr", "p_tail"])
    #expect(played == ["p_new"])

    // When nothing is playing, playNow inserts at index 0.
    let idleQueue = SpyQueue(initialItems: cards)
    let idleModel = AddLinkViewModel(
      capturer: FakeCapturer(result: .success(ready)), queue: idleQueue, clipboard: SpyClipboard(),
      currentPlayingPostId: { nil })
    idleModel.input = "https://example.com/now2"
    await idleModel.submit()
    _ = await idleModel.confirmAdd(action: .playNow)
    #expect(await idleQueue.queue().map(\.postId) == ["p_new", "p_prev", "p_curr", "p_tail"])
  }

  @Test func `PersistentPlaybackQueue shifts interrupted post next and preserves breakpoint`()
    async throws
  {
    let tempDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_addlink_queue_\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tempDir) }
    let keychain = InMemoryAddLinkKeychain()
    let stateStore = try EncryptedLocalUserStateStore(directory: tempDir, keychain: keychain)
    await stateStore.activateAccount(accountId: "acc_1")
    await stateStore.saveCurrentPlayback(
      PlaybackPositionRecord(postId: "p2", subtitleUnitId: "u_5", subtitleNumber: 5))

    let cards = ["p1", "p2", "p3", "p_new", "p_after"].map { id in
      PostCardModel(
        postId: id, title: id, sourceDomain: "example.com", excerpt: nil, mediaKind: .none,
        isSample: false, isFavorite: false)
    }
    let library = StubPostLibrary(recommended: cards)
    let queue = PersistentPlaybackQueue(
      library: library, initialPostIds: ["p1", "p2", "p3"], localStateStore: stateStore,
      epochMsProvider: { 1_000 })

    await queue.insertAfterCurrent(postId: "p_after")
    #expect(await queue.queue().map(\.postId) == ["p1", "p2", "p_after", "p3"])

    await queue.insertAsCurrentAndShift(postId: "p_new")
    #expect(await queue.queue().map(\.postId) == ["p1", "p_new", "p2", "p_after", "p3"])
    let breakpoint = await stateStore.loadCurrentPlayback()
    #expect(breakpoint?.postId == "p2")
    #expect(breakpoint?.subtitleNumber == 5)
    #expect(breakpoint?.subtitleUnitId == "u_5")
  }

  @Test func `Duplicate link shows already in playlist notice and does not enqueue`()
    async throws
  {
    let existingUrl = try #require(URL(string: "https://example.com/t/1"))
    let existing = PostCardModel(
      postId: "p_existing", title: "Existing", sourceDomain: "example.com", sourceUrl: existingUrl,
      excerpt: nil, mediaKind: .none, isSample: false, isFavorite: false)
    let queue = SpyQueue(initialItems: [existing])
    let capturer = FakeCapturer(
      result: .success(
        PostCaptureEntry(
          id: "c_dup", sourceDomain: "example.com", title: "Dup",
          status: .ready(postId: "p_existing"))))
    let model = AddLinkViewModel(capturer: capturer, queue: queue, clipboard: SpyClipboard())

    model.input = "https://Example.com/t/1/"
    await model.submit()
    #expect(model.statusNotice == AddLinkCopy.alreadyInPlaylist)
    #expect(await capturer.submitted.isEmpty)
    #expect(await queue.queue().count == 1)

    // Editing clears duplicate notice; duplicate detected by postId at ready is also blocked.
    model.input = "https://other.example.com/post"
    #expect(model.statusNotice == nil)
    await model.submit()
    #expect(model.statusNotice == AddLinkCopy.alreadyInPlaylist)
    #expect(await queue.queue().count == 1)
  }

  @Test func `QR scanner non-http payload shows notice and continues scanning`() {
    let authorizer = StubCameraAuthorizer(status: .authorized, granted: true)
    let torch = SpyTorchController(hasTorch: true)
    let scanner = QRScannerViewModel(
      authorizer: authorizer, torchController: torch, isScannerSupported: true)

    #expect(scanner.handleScannedPayload("plain text not url") == nil)
    #expect(scanner.invalidPayloadMessage == AddLinkCopy.invalidQRCode)

    #expect(scanner.handleScannedPayload("ftp://example.com/file") == nil)
    #expect(scanner.invalidPayloadMessage == AddLinkCopy.invalidQRCode)

    let valid = scanner.handleScannedPayload("https://example.com/t/42")
    #expect(valid?.absoluteString == "https://example.com/t/42")
    #expect(scanner.invalidPayloadMessage == nil)
  }

  @Test
  func `QR scanner denied camera permission shows open settings action and toggles torch`()
    async
  {
    let authorizer = StubCameraAuthorizer(status: .notDetermined, granted: false)
    let torch = SpyTorchController(hasTorch: true)
    var settingsOpenedCount = 0
    let scanner = QRScannerViewModel(
      authorizer: authorizer,
      torchController: torch,
      openSettingsHandler: { settingsOpenedCount += 1 },
      isScannerSupported: true
    )

    // Permission is never requested before tapping 扫码添加.
    #expect(authorizer.requestCount == 0)

    await scanner.requestAccessOnOpen()
    #expect(authorizer.requestCount == 1)
    #expect(scanner.permissionState == .denied)
    #expect(scanner.showsPermissionGuide)

    scanner.openSettings()
    #expect(settingsOpenedCount == 1)

    // Authorized scanner exposes torch toggle and turns off torch on valid code.
    let authScanner = QRScannerViewModel(
      authorizer: StubCameraAuthorizer(status: .authorized, granted: true),
      torchController: torch,
      isScannerSupported: true
    )
    await authScanner.requestAccessOnOpen()
    #expect(authScanner.isTorchAvailable)
    authScanner.toggleTorch()
    #expect(authScanner.isTorchOn)
    _ = authScanner.handleScannedPayload("https://example.com/t/99")
    #expect(!authScanner.isTorchOn)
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
