import Foundation
import IngestKit
import ShareExtensionCore
import SharedKit
import Testing

private struct FixedPublicDNSResolver: DNSResolving {
  func resolveIPAddresses(for host: String) async throws -> [String] {
    if host == "127.0.0.1" || host == "localhost" { return ["127.0.0.1"] }
    return ["93.184.216.34"]
  }
}

private actor CountingWebContainerFactory: WebPageContainerCreating {
  private(set) var createdCount = 0
  private let html: String

  init(html: String) {
    self.html = html
  }

  func makeContainer() async -> any WebPageContainerProtocol {
    createdCount += 1
    return StubWebContainer(html: html)
  }
}

private actor StubWebContainer: WebPageContainerProtocol {
  private let html: String
  init(html: String) { self.html = html }
  func injectMemoryCookies(_ cookies: [HTTPCookiePayload]) async {}
  func loadAndExtractHTML(url: URL, timeoutMs: Int) async throws -> String { html }
  func cancelAndTeardown() async {}
  func purgeWebsiteData() async {}
}

private actor MockPinnedTransport: PinnedEndpointTransporting {
  private let html: String
  private(set) var fetchCount = 0

  init(html: String) {
    self.html = html
  }

  func sendGET(
    ticket: PinnedEndpointTicket,
    headers: [String: String],
    timeoutMs: Int
  ) async throws -> PinnedTransportStream {
    fetchCount += 1
    let payload = Data(html.utf8)
    let stream = AsyncThrowingStream<Data, Error> { continuation in
      continuation.yield(payload)
      continuation.finish()
    }
    return PinnedTransportStream(
      statusCode: 200,
      headers: ["content-type": "text/html; charset=utf-8"],
      bodyStream: stream
    )
  }
}

private actor MemoryPostStoreForCapture: EncryptedPostStoring {
  private(set) var saved: [String: CanonicalPost] = [:]

  func savePost(_ post: CanonicalPost, nowEpochMs: Int64) async throws(StorageSecurityError) {
    saved[post.postId] = post
  }

  func loadPost(postId: String) async throws(StorageSecurityError) -> CanonicalPost? {
    saved[postId]
  }

  func verifyUnitSha256(postId: String, unitId: String, expectedSha256: String)
    async throws(StorageSecurityError) -> Bool
  {
    saved[postId]?.units.first(where: { $0.unitId == unitId })?.textSha256 == expectedSha256
  }

  func recordAudioSegment(_ segment: AudioSegmentRecord) async throws(StorageSecurityError) {}

  func enforceStoragePolicy(maxAudioBytes: Int64, retentionDays: Int, nowEpochMs: Int64)
    async throws(StorageSecurityError)
  {}

  func performCryptoShredding(scope: WipeScope) async throws(StorageSecurityError) {
    saved.removeAll()
  }
}

struct PostCaptureServiceTests {
  private static let sampleHTML = """
    <html><body>
      <article data-unit-id="u_body" data-author-id="op_1">Real post body text for capture test</article>
      <div class="comment" data-unit-id="u_c1" data-author-id="c_1">First listener comment</div>
    </body></html>
    """

  @Test
  func backgroundAudioPrefetchesPublicPostWithZeroWebKitInstances() async throws {
    let factory = CountingWebContainerFactory(html: Self.sampleHTML)
    let transport = MockPinnedTransport(html: Self.sampleHTML)
    let store = MemoryPostStoreForCapture()
    let keychain = InMemoryKeychainVault()
    let extractor = OnDemandWebKitExtractor(
      urlValidator: OutboundURLSecurityValidator(dnsResolver: FixedPublicDNSResolver()),
      keychain: keychain,
      containerFactory: factory
    )
    let service = PostCaptureService(
      dnsResolver: FixedPublicDNSResolver(),
      transport: transport,
      webKitExtractor: extractor,
      postStore: store,
      keychain: keychain
    )

    await service.setForegroundScreenActive(false)
    await service.setBackgroundAudioPlaybackActive(true)
    let url = try #require(URL(string: "https://news.ycombinator.com/item?id=999"))
    let entry = try await service.submitLink(url, origin: .pasteButton)

    if case .ready(let postId) = entry.status {
      let saved = try await store.loadPost(postId: postId)
      #expect(saved != nil)
    } else {
      Issue.record("Expected .ready status, got \(entry.status)")
    }
    #expect(await factory.createdCount == 0)
    #expect(await transport.fetchCount == 1)
  }

  @Test
  func backgroundWithoutAudioDefersAndResumesOnForeground() async throws {
    let factory = CountingWebContainerFactory(html: Self.sampleHTML)
    let transport = MockPinnedTransport(html: Self.sampleHTML)
    let store = MemoryPostStoreForCapture()
    let keychain = InMemoryKeychainVault()
    let extractor = OnDemandWebKitExtractor(
      urlValidator: OutboundURLSecurityValidator(dnsResolver: FixedPublicDNSResolver()),
      keychain: keychain,
      containerFactory: factory
    )
    let service = PostCaptureService(
      dnsResolver: FixedPublicDNSResolver(),
      transport: transport,
      webKitExtractor: extractor,
      postStore: store,
      keychain: keychain
    )

    await service.setForegroundScreenActive(false)
    await service.setBackgroundAudioPlaybackActive(false)
    let url = try #require(URL(string: "https://news.ycombinator.com/item?id=1001"))
    let entry = try await service.submitLink(url, origin: .pasteButton)

    #expect(entry.status == .awaitingForegroundCapture(domain: "news.ycombinator.com"))
    #expect(await transport.fetchCount == 0)
    #expect(await factory.createdCount == 0)

    await service.setForegroundScreenActive(true)
    let captures = await service.currentCaptures()
    guard let updated = captures.first else {
      Issue.record("Missing capture entry after foreground resume")
      return
    }
    if case .ready = updated.status {
      #expect(await transport.fetchCount == 1)
    } else {
      Issue.record("Expected foreground auto-resume to reach .ready, got \(updated.status)")
    }
  }

  @Test
  func siteGatedPostDefersInBackgroundAndResumesAfterSiteLogin() async throws {
    let factory = CountingWebContainerFactory(html: Self.sampleHTML)
    let store = MemoryPostStoreForCapture()
    let keychain = InMemoryKeychainVault()
    let extractor = OnDemandWebKitExtractor(
      urlValidator: OutboundURLSecurityValidator(dnsResolver: FixedPublicDNSResolver()),
      keychain: keychain,
      containerFactory: factory
    )
    let service = PostCaptureService(
      dnsResolver: FixedPublicDNSResolver(),
      transport: MockPinnedTransport(html: Self.sampleHTML),
      webKitExtractor: extractor,
      postStore: store,
      keychain: keychain
    )

    await service.setForegroundScreenActive(false)
    let gatedURL = try #require(URL(string: "https://linux.do/t/topic/123"))
    let bgEntry = try await service.submitLink(gatedURL, origin: .pasteButton)
    #expect(bgEntry.status == .awaitingForegroundCapture(domain: "linux.do"))
    #expect(await factory.createdCount == 0)

    await service.setForegroundScreenActive(true)
    let fgEntry = await service.currentCaptures().first
    #expect(fgEntry?.status == .awaitingSiteLogin(domain: "linux.do"))

    let cookies = [
      HTTPCookiePayload(
        name: "sid", value: "tok", domain: "linux.do", path: "/", isSecure: true, isHTTPOnly: true)
    ]
    let encodedCookies = try JSONEncoder().encode(cookies)
    try await keychain.saveSecret(encodedCookies, accountKey: "cookie.linux.do")

    await service.resumeAfterSiteLogin(domain: "linux.do")
    let afterLogin = await service.currentCaptures().first
    if case .ready = afterLogin?.status {
      #expect(await factory.createdCount == 1)
    } else {
      Issue.record(
        "Expected .ready after site login, got \(String(describing: afterLogin?.status))")
    }
  }

  @Test
  func inboxConsumptionImportsSealedShareExtensionEnvelope() async throws {
    let tempDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_capture_inbox_\(UUID().uuidString)", isDirectory: true)
    try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: tempDir) }

    let pair = InboxEnvelopeCrypto.generateKeyPair()
    let pubURL = tempDir.appendingPathComponent("inbox_public_key.bin")
    let inboxDir = tempDir.appendingPathComponent("Inbox", isDirectory: true)
    try pair.publicKeyRaw.write(to: pubURL)

    let grabber = ShareExtensionGrabCoordinator(
      dnsResolver: FixedPublicDNSResolver(),
      transport: MockPinnedTransport(html: Self.sampleHTML),
      publicKeyProvider: FileInboxPublicKeyProvider(publicKeyURL: pubURL),
      inboxDirectory: inboxDir
    )
    let sharedURL = try #require(URL(string: "https://news.ycombinator.com/item?id=2048"))
    _ = try await grabber.processSharedURL(sharedURL)

    let keychain = InMemoryKeychainVault()
    try await keychain.saveSecret(pair.privateKeyRaw, accountKey: "inbox.ecdh.private.v1")
    let store = MemoryPostStoreForCapture()
    let extractor = OnDemandWebKitExtractor(
      urlValidator: OutboundURLSecurityValidator(dnsResolver: FixedPublicDNSResolver()),
      keychain: keychain,
      containerFactory: CountingWebContainerFactory(html: Self.sampleHTML)
    )
    let consumer = InboxConsumerCoordinator(
      inboxDirectory: inboxDir, keychain: keychain, postStore: store, webKitExtractor: extractor)
    let service = PostCaptureService(
      dnsResolver: FixedPublicDNSResolver(),
      transport: MockPinnedTransport(html: Self.sampleHTML),
      webKitExtractor: extractor,
      inboxConsumer: consumer,
      postStore: store,
      keychain: keychain
    )

    let imported = await service.ingestSharedInboxEnvelopes()
    #expect(imported.count == 1)
    if case .ready(let postId) = imported.first?.status {
      #expect(try await store.loadPost(postId: postId) != nil)
    } else {
      Issue.record("Expected imported envelope to produce .ready entry")
    }
  }

  @Test
  func loopbackLinkIsRejectedAsBlockedAddress() async throws {
    let keychain = InMemoryKeychainVault()
    let extractor = OnDemandWebKitExtractor(
      urlValidator: OutboundURLSecurityValidator(dnsResolver: FixedPublicDNSResolver()),
      keychain: keychain,
      containerFactory: CountingWebContainerFactory(html: Self.sampleHTML)
    )
    let service = PostCaptureService(
      dnsResolver: FixedPublicDNSResolver(),
      transport: MockPinnedTransport(html: Self.sampleHTML),
      webKitExtractor: extractor,
      postStore: MemoryPostStoreForCapture(),
      keychain: keychain
    )
    let blockedURL = try #require(URL(string: "https://127.0.0.1/admin"))
    await #expect(throws: LinkRejection.blockedAddress) {
      _ = try await service.submitLink(blockedURL, origin: .pasteButton)
    }
  }
}
