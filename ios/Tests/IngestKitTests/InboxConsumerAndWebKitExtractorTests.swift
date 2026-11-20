import Foundation
import IngestKit
import SharedKit
import XCTest

#if canImport(ShareExtensionCore)
  import ShareExtensionCore
#endif

private actor MockWebContainer: WebPageContainerProtocol {
  let htmlResponse: String
  let extractionDelayMs: Int
  private(set) var injectedCookies: [HTTPCookiePayload] = []
  private(set) var didTeardown = false
  private(set) var didPurgeCache = false

  init(htmlResponse: String, extractionDelayMs: Int = 0) {
    self.htmlResponse = htmlResponse
    self.extractionDelayMs = extractionDelayMs
  }

  func injectMemoryCookies(_ cookies: [HTTPCookiePayload]) async {
    injectedCookies = cookies
  }

  func loadAndExtractHTML(url: URL, timeoutMs: Int) async throws -> String {
    if extractionDelayMs > 0 {
      try await Task.sleep(for: .milliseconds(extractionDelayMs))
    }
    try Task.checkCancellation()
    return htmlResponse
  }

  func cancelAndTeardown() async {
    didTeardown = true
  }

  func purgeWebsiteData() async {
    didPurgeCache = true
  }
}

private actor MockWebContainerFactory: WebPageContainerCreating {
  private(set) var createdContainers: [MockWebContainer] = []
  private var nextHTML: String
  private var nextDelayMs: Int

  init(nextHTML: String, nextDelayMs: Int = 0) {
    self.nextHTML = nextHTML
    self.nextDelayMs = nextDelayMs
  }

  func makeContainer() async -> any WebPageContainerProtocol {
    let container = MockWebContainer(htmlResponse: nextHTML, extractionDelayMs: nextDelayMs)
    createdContainers.append(container)
    return container
  }
}

private actor StaticDNSResolver: DNSResolving {
  let ipsByHost: [String: [String]]
  init(ipsByHost: [String: [String]]) { self.ipsByHost = ipsByHost }
  func resolveIPAddresses(for host: String) async throws -> [String] {
    ipsByHost[host.lowercased()] ?? []
  }
}

private struct StaticClock: IngestionClock {
  let nowMs: Int64
  func nowEpochMs() -> Int64 { nowMs }
}

final class InboxConsumerAndWebKitExtractorTests: XCTestCase {
  func testInboxConsumerDecryptsSavesWipesConsumedAndShredsCorruptedEnvelopes() async throws {
    let inboxDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_ingest_inbox_\(UUID().uuidString)")
    let storeDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_ingest_store_\(UUID().uuidString)")
    defer {
      try? FileManager.default.removeItem(at: inboxDir)
      try? FileManager.default.removeItem(at: storeDir)
    }

    let keys = InboxEnvelopeCrypto.generateKeyPair()
    let keychain = InMemoryKeychainVault()
    try await keychain.saveSecret(keys.privateKeyRaw, accountKey: "inbox.ecdh.private.v1")
    let store = try EncryptedPostStore(rootDirectory: storeDir, keychain: keychain)

    let postUnit = CanonicalUnit(
      unitId: "u_pub_1",
      unitKind: .postBody,
      authorId: "op_1",
      isAnonymous: false,
      parentId: nil,
      rawText: "Inbox valid post"
    )
    let validPost = CanonicalPost(
      postId: "post_pub_1",
      sourceUrl: "https://www.reddit.com/r/swift/1",
      sourceDomain: "www.reddit.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "en-US",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [postUnit]
    )

    let sealedPost = try InboxEnvelopeCrypto.seal(
      payload: .grabbedPublicPost(validPost),
      recipientPublicKeyRaw: keys.publicKeyRaw,
      envelopeId: "env_valid_01",
      nowEpochMs: 1_763_600_400_000
    )
    _ = try InboxEnvelopeCrypto.atomicDeliverToInbox(envelope: sealedPost, inboxDirectory: inboxDir)

    let sealedDeferred = try InboxEnvelopeCrypto.seal(
      payload: .deferredLoginRequiredUrl(
        url: "https://www.zhihu.com/question/999", sourceDomain: "www.zhihu.com"),
      recipientPublicKeyRaw: keys.publicKeyRaw,
      envelopeId: "env_defer_02",
      nowEpochMs: 1_763_600_400_100
    )
    _ = try InboxEnvelopeCrypto.atomicDeliverToInbox(
      envelope: sealedDeferred, inboxDirectory: inboxDir)

    // Corrupted envelope signed with wrong key + invalid JSON envelope
    let wrongKeys = InboxEnvelopeCrypto.generateKeyPair()
    let tampered = try InboxEnvelopeCrypto.seal(
      payload: .deferredLoginRequiredUrl(
        url: "https://evil.com/x", sourceDomain: "evil.com"),
      recipientPublicKeyRaw: wrongKeys.publicKeyRaw,
      envelopeId: "env_tampered_03",
      nowEpochMs: 1_763_600_400_200
    )
    _ = try InboxEnvelopeCrypto.atomicDeliverToInbox(envelope: tampered, inboxDirectory: inboxDir)
    let corruptFile = inboxDir.appendingPathComponent("ready_1763600400300_corrupt.env")
    try Data("not-json".utf8).write(to: corruptFile)

    // In-flight tmp_*.env file must NOT be consumed or deleted
    let tmpFile = inboxDir.appendingPathComponent("tmp_inflight.env")
    try Data("inflight".utf8).write(to: tmpFile)

    let factory = MockWebContainerFactory(nextHTML: "<html></html>")
    let extractor = OnDemandWebKitExtractor(
      config: IngestionRuntimeConfig(),
      publicPolicy: PublicSourcePolicy.defaultPolicy,
      urlValidator: OutboundURLSecurityValidator(dnsResolver: StaticDNSResolver(ipsByHost: [:])),
      keychain: keychain,
      containerFactory: factory,
      domExtractor: DeterministicDOMExtractor()
    )
    let consumer = InboxConsumerCoordinator(
      inboxDirectory: inboxDir,
      keychain: keychain,
      postStore: store,
      webKitExtractor: extractor,
      clock: StaticClock(nowMs: 1_763_600_500_000)
    )

    let imported = try await consumer.consumeInboxEnvelopes()
    XCTAssertEqual(imported.count, 1)
    XCTAssertEqual(imported[0].postId, "post_pub_1")

    let shaValid = try await store.verifyUnitSha256(
      postId: "post_pub_1", unitId: "u_pub_1", expectedSha256: postUnit.textSha256)
    XCTAssertTrue(shaValid)

    let remainingFiles = try FileManager.default.contentsOfDirectory(atPath: inboxDir.path)
    XCTAssertEqual(remainingFiles, ["tmp_inflight.env"])

    let pending = await consumer.pendingDeferredTasks()
    XCTAssertEqual(pending.count, 1)
    XCTAssertEqual(pending[0].sourceDomain, "www.zhihu.com")
  }

  func testOnDemandWebKitExtractorEnforcesForegroundLockPrivateDomainAndBackgroundTeardown()
    async throws
  {
    let html = """
      <html lang="zh-CN"><body>
      <article data-pcr-role="post" data-unit-id="u_zhihu_post" data-author-id="op_zhihu">
        需要登录后抓取的帖子正文
      </article>
      <div data-pcr-role="comment" data-unit-id="u_zhihu_c1" data-author-id="c_user_1">
        登录后可见评论
      </div>
      </body></html>
      """
    let keychain = InMemoryKeychainVault()
    let cookies = [
      HTTPCookiePayload(
        name: "z_c0", value: "secret_session_token", domain: "www.zhihu.com", path: "/",
        isSecure: true, isHTTPOnly: true)
    ]
    try await keychain.saveSecret(
      try JSONEncoder().encode(cookies), accountKey: "cookie.www.zhihu.com")

    let dns = StaticDNSResolver(ipsByHost: ["www.zhihu.com": ["104.16.132.229"]])
    let slowFactory = MockWebContainerFactory(nextHTML: html, nextDelayMs: 300)
    let extractor = OnDemandWebKitExtractor(
      config: IngestionRuntimeConfig(nPrePosts: 3, cBatchComments: 70),
      publicPolicy: PublicSourcePolicy.defaultPolicy,
      urlValidator: OutboundURLSecurityValidator(dnsResolver: dns),
      keychain: keychain,
      containerFactory: slowFactory,
      domExtractor: DeterministicDOMExtractor()
    )

    // 1. Background state MUST refuse creating WebKit container
    let targetUrl = try XCTUnwrap(URL(string: "https://www.zhihu.com/question/42"))
    do {
      _ = try await extractor.extractSinglePost(url: targetUrl, sourceDomain: "www.zhihu.com")
      XCTFail("Expected backgroundExecutionForbidden when foreground/screen is inactive")
    } catch IngestError.backgroundExecutionForbidden {
      let created = await slowFactory.createdContainers
      XCTAssertEqual(created.count, 0)
    }

    // 2. Foreground active: extracts post with injected memory cookies & locks .privateDomain
    let fastFactory = MockWebContainerFactory(nextHTML: html, nextDelayMs: 10)
    let activeExtractor = OnDemandWebKitExtractor(
      config: IngestionRuntimeConfig(nPrePosts: 3, cBatchComments: 70),
      publicPolicy: PublicSourcePolicy.defaultPolicy,
      urlValidator: OutboundURLSecurityValidator(dnsResolver: dns),
      keychain: keychain,
      containerFactory: fastFactory,
      domExtractor: DeterministicDOMExtractor()
    )
    await activeExtractor.setForegroundScreenActive(true)
    let post = try await activeExtractor.extractSinglePost(
      url: targetUrl, sourceDomain: "www.zhihu.com")
    XCTAssertEqual(post.clientCacheDomain, .privateDomain)
    XCTAssertEqual(post.units.count, 2)

    let containers = await fastFactory.createdContainers
    XCTAssertEqual(containers.count, 1)
    let injected = await containers[0].injectedCookies
    XCTAssertEqual(injected, cookies)
    // After extraction queue finishes, container is torn down & purged
    let activeCountAfterIdle = await activeExtractor.activeInstanceCount()
    XCTAssertEqual(activeCountAfterIdle, 0)

    // 3. Background transition mid-extraction cancels task, tears down container & purges web cache
    let longFactory = MockWebContainerFactory(nextHTML: html, nextDelayMs: 1000)
    let midFlightExtractor = OnDemandWebKitExtractor(
      config: IngestionRuntimeConfig(),
      publicPolicy: PublicSourcePolicy.defaultPolicy,
      urlValidator: OutboundURLSecurityValidator(dnsResolver: dns),
      keychain: keychain,
      containerFactory: longFactory,
      domExtractor: DeterministicDOMExtractor()
    )
    await midFlightExtractor.setForegroundScreenActive(true)
    let extractionTask = Task {
      try await midFlightExtractor.extractSinglePost(url: targetUrl, sourceDomain: "www.zhihu.com")
    }
    try await Task.sleep(for: .milliseconds(50))
    await midFlightExtractor.handleDidEnterBackground()

    do {
      _ = try await extractionTask.value
      XCTFail("Expected mid-flight extraction to cancel on background transition")
    } catch {
      // expected cancellation or background teardown error
    }
    let activeAfterBg = await midFlightExtractor.activeInstanceCount()
    let purgeCount = await midFlightExtractor.cachePurgeCount()
    XCTAssertEqual(activeAfterBg, 0)
    XCTAssertGreaterThanOrEqual(purgeCount, 1)
    let bgContainers = await longFactory.createdContainers
    if let firstContainer = bgContainers.first {
      let didTeardown = await firstContainer.didTeardown
      let didPurge = await firstContainer.didPurgeCache
      XCTAssertTrue(didTeardown)
      XCTAssertTrue(didPurge)
    }
  }

  func testPrefetchBatchCapsAtNPrePostsReusesSingleContainerAndConsumerForwardsBackground()
    async throws
  {
    let html = """
      <html lang="en-US"><body>
      <article data-pcr-role="post" data-unit-id="u_batch_p" data-author-id="op_batch">
        Batch prefetched post
      </article>
      </body></html>
      """
    let keychain = InMemoryKeychainVault()
    let dns = StaticDNSResolver(ipsByHost: ["www.zhihu.com": ["104.16.132.229"]])
    let factory = MockWebContainerFactory(nextHTML: html, nextDelayMs: 5)
    let extractor = OnDemandWebKitExtractor(
      config: IngestionRuntimeConfig(nPrePosts: 3, cBatchComments: 70),
      publicPolicy: PublicSourcePolicy.defaultPolicy,
      urlValidator: OutboundURLSecurityValidator(dnsResolver: dns),
      keychain: keychain,
      containerFactory: factory,
      domExtractor: DeterministicDOMExtractor()
    )
    await extractor.setForegroundScreenActive(true)

    let urls = try (1...5).map { idx in
      try XCTUnwrap(URL(string: "https://www.zhihu.com/question/\(idx)"))
    }
    let posts = try await extractor.extractPrefetchBatch(urls: urls)
    XCTAssertEqual(posts.count, 3)
    XCTAssertTrue(posts.allSatisfy { $0.clientCacheDomain == .privateDomain })

    let containers = await factory.createdContainers
    XCTAssertEqual(containers.count, 1, "Single-instance container should be reused across batch")
    let activeAfterBatch = await extractor.activeInstanceCount()
    XCTAssertEqual(activeAfterBatch, 0)

    let inboxDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_bg_fwd_\(UUID().uuidString)")
    let storeDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_bg_store_\(UUID().uuidString)")
    defer {
      try? FileManager.default.removeItem(at: inboxDir)
      try? FileManager.default.removeItem(at: storeDir)
    }
    let store = try EncryptedPostStore(rootDirectory: storeDir, keychain: keychain)
    let consumer = InboxConsumerCoordinator(
      inboxDirectory: inboxDir,
      keychain: keychain,
      postStore: store,
      webKitExtractor: extractor
    )
    let purgesBefore = await extractor.cachePurgeCount()
    await consumer.handleDidEnterBackground()
    let purgesAfter = await extractor.cachePurgeCount()
    XCTAssertEqual(purgesAfter, purgesBefore + 1)
  }

  func testConsumerProcessesDeferredQueueIntoEncryptedStoreAndPreservesOnMissingKey() async throws {
    let inboxDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_defer_flow_\(UUID().uuidString)")
    let storeDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_defer_store_\(UUID().uuidString)")
    defer {
      try? FileManager.default.removeItem(at: inboxDir)
      try? FileManager.default.removeItem(at: storeDir)
    }

    let keys = InboxEnvelopeCrypto.generateKeyPair()
    let sealedDeferred = try InboxEnvelopeCrypto.seal(
      payload: .deferredLoginRequiredUrl(
        url: "https://www.zhihu.com/question/888", sourceDomain: "www.zhihu.com"),
      recipientPublicKeyRaw: keys.publicKeyRaw,
      envelopeId: "env_defer_flow",
      nowEpochMs: 1_763_600_600_000
    )
    let deliveredURL = try InboxEnvelopeCrypto.atomicDeliverToInbox(
      envelope: sealedDeferred, inboxDirectory: inboxDir)

    let keychain = InMemoryKeychainVault()
    let store = try EncryptedPostStore(rootDirectory: storeDir, keychain: keychain)
    let html = """
      <html lang="zh-CN"><body>
      <article data-pcr-role="post" data-unit-id="u_def_post" data-author-id="op_def">
        深度抓取落盘正文
      </article>
      </body></html>
      """
    let factory = MockWebContainerFactory(nextHTML: html, nextDelayMs: 5)
    let dns = StaticDNSResolver(ipsByHost: ["www.zhihu.com": ["104.16.132.229"]])
    let extractor = OnDemandWebKitExtractor(
      config: IngestionRuntimeConfig(),
      publicPolicy: PublicSourcePolicy.defaultPolicy,
      urlValidator: OutboundURLSecurityValidator(dnsResolver: dns),
      keychain: keychain,
      containerFactory: factory,
      domExtractor: DeterministicDOMExtractor()
    )
    let consumer = InboxConsumerCoordinator(
      inboxDirectory: inboxDir,
      keychain: keychain,
      postStore: store,
      webKitExtractor: extractor,
      clock: StaticClock(nowMs: 1_763_600_650_000)
    )

    // Missing private key must preserve ready_*.env and throw
    do {
      _ = try await consumer.consumeInboxEnvelopes()
      XCTFail("Expected encryptionKeyUnavailable when inbox private key is absent")
    } catch StorageSecurityError.encryptionKeyUnavailable {
      XCTAssertTrue(FileManager.default.fileExists(atPath: deliveredURL.path))
    }

    try await keychain.saveSecret(keys.privateKeyRaw, accountKey: "inbox.ecdh.private.v1")
    let immediate = try await consumer.consumeInboxEnvelopes()
    XCTAssertTrue(immediate.isEmpty)
    XCTAssertFalse(FileManager.default.fileExists(atPath: deliveredURL.path))

    await extractor.setForegroundScreenActive(true)
    let deepGrabbed = try await consumer.processPendingDeepGrabs()
    XCTAssertEqual(deepGrabbed.count, 1)
    XCTAssertEqual(deepGrabbed[0].clientCacheDomain, .privateDomain)
    let verified = try await store.verifyUnitSha256(
      postId: deepGrabbed[0].postId,
      unitId: "u_def_post",
      expectedSha256: deepGrabbed[0].units[0].textSha256
    )
    XCTAssertTrue(verified)
    let remainingPending = await consumer.pendingDeferredTasks()
    XCTAssertTrue(remainingPending.isEmpty)
  }
}
