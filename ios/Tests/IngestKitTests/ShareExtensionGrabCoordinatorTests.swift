import Foundation
import IngestKit
import SharedKit
import XCTest

#if canImport(ShareExtensionCore)
  import ShareExtensionCore
#endif

private actor StubDNSResolver: DNSResolving {
  let ipsByHost: [String: [String]]

  init(ipsByHost: [String: [String]]) {
    self.ipsByHost = ipsByHost
  }

  func resolveIPAddresses(for host: String) async throws -> [String] {
    ipsByHost[host.lowercased()] ?? []
  }
}

private actor StubPinnedTransport: PinnedEndpointTransporting {
  let statusCode: Int
  let body: Data
  let simulatedDelayMs: Int

  init(statusCode: Int = 200, body: Data = Data(), simulatedDelayMs: Int = 0) {
    self.statusCode = statusCode
    self.body = body
    self.simulatedDelayMs = simulatedDelayMs
  }

  func sendGET(
    ticket: PinnedEndpointTicket,
    headers: [String: String],
    timeoutMs: Int
  ) async throws -> PinnedTransportStream {
    let status = statusCode
    let payload = body
    let delay = simulatedDelayMs
    let stream = AsyncThrowingStream<Data, Error> { continuation in
      let producerTask = Task {
        do {
          if delay > 0 {
            try await Task.sleep(for: .milliseconds(delay))
          }
          continuation.yield(payload)
          continuation.finish()
        } catch {
          continuation.finish(throwing: error)
        }
      }
      continuation.onTermination = { _ in
        producerTask.cancel()
      }
    }
    return PinnedTransportStream(statusCode: status, headers: [:], bodyStream: stream)
  }
}

private struct FixedClock: IngestionClock {
  let fixedEpochMs: Int64
  func nowEpochMs() -> Int64 { fixedEpochMs }
}

final class ShareExtensionGrabCoordinatorTests: XCTestCase {
  func testPublicAllowlistedSourceGrabsSealsPublicKeyEnvelopeAndDeliversAtomically() async throws {
    let inboxDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_share_inbox_\(UUID().uuidString)")
    let publicKeyUrl = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_pub_\(UUID().uuidString).bin")
    defer {
      try? FileManager.default.removeItem(at: inboxDir)
      try? FileManager.default.removeItem(at: publicKeyUrl)
    }

    let keys = InboxEnvelopeCrypto.generateKeyPair()
    try keys.publicKeyRaw.write(to: publicKeyUrl)

    let html = """
      <html lang="en-US">
      <body>
        <article data-pcr-role="post" data-unit-id="u_post_main" data-author-id="op_alice">
          Main post content about Swift concurrency
        </article>
        <div data-pcr-role="comment" data-unit-id="u_cmt_1" data-author-id="user_bob" data-parent-id="u_post_main" data-dom-confidence="0.95" data-upvotes="42">
          Great explanation of actor isolation
        </div>
      </body>
      </html>
      """
    let dns = StubDNSResolver(ipsByHost: ["www.reddit.com": ["151.101.65.140"]])
    let transport = StubPinnedTransport(statusCode: 200, body: Data(html.utf8), simulatedDelayMs: 0)
    let coordinator = ShareExtensionGrabCoordinator(
      config: IngestionRuntimeConfig(),
      publicPolicy: PublicSourcePolicy.defaultPolicy,
      dnsResolver: dns,
      transport: transport,
      domExtractor: DeterministicDOMExtractor(),
      publicKeyProvider: FileInboxPublicKeyProvider(publicKeyURL: publicKeyUrl),
      inboxDirectory: inboxDir,
      clock: FixedClock(fixedEpochMs: 1_763_600_100_000)
    )

    let url = try XCTUnwrap(URL(string: "https://www.reddit.com/r/swift/comments/abc123/test"))
    let outcome = try await coordinator.processSharedURL(url)
    guard case .deliveredPublicPost(let envelopeURL, _, let unitCount) = outcome else {
      XCTFail("Expected deliveredPublicPost outcome")
      return
    }
    XCTAssertTrue(envelopeURL.lastPathComponent.hasPrefix("ready_"))
    XCTAssertEqual(unitCount, 2)

    let files = try FileManager.default.contentsOfDirectory(atPath: inboxDir.path)
    XCTAssertEqual(files.count, 1)
    XCTAssertFalse(files.contains { $0.hasPrefix("tmp_") })

    let envelopeData = try Data(contentsOf: envelopeURL)
    let sealed = try JSONDecoder().decode(SealedInboxEnvelope.self, from: envelopeData)
    let opened = try InboxEnvelopeCrypto.open(
      envelope: sealed, recipientPrivateKeyRaw: keys.privateKeyRaw)
    guard case .grabbedPublicPost(let post) = opened else {
      XCTFail("Expected grabbedPublicPost inside sealed envelope")
      return
    }
    XCTAssertEqual(post.clientCacheDomain, .publicDomain)
    XCTAssertEqual(post.sourceDomain, "www.reddit.com")
    XCTAssertEqual(post.units.count, 2)
    XCTAssertEqual(post.units[0].unitKind, .postBody)
    XCTAssertEqual(post.units[1].parentId, "u_post_main")
  }

  func testTimeoutDowngradesPublicSourceToDeferredEnvelopeAndDelivers() async throws {
    let inboxDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_share_timeout_\(UUID().uuidString)")
    let publicKeyUrl = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_pub_timeout_\(UUID().uuidString).bin")
    defer {
      try? FileManager.default.removeItem(at: inboxDir)
      try? FileManager.default.removeItem(at: publicKeyUrl)
    }

    let keys = InboxEnvelopeCrypto.generateKeyPair()
    try keys.publicKeyRaw.write(to: publicKeyUrl)

    let dns = StubDNSResolver(ipsByHost: ["www.reddit.com": ["151.101.65.140"]])
    let slowTransport = StubPinnedTransport(
      statusCode: 200,
      body: Data("<html><body>too late</body></html>".utf8),
      simulatedDelayMs: 400
    )
    let coordinator = ShareExtensionGrabCoordinator(
      config: IngestionRuntimeConfig(extGrabTimeoutMs: 40),
      publicPolicy: PublicSourcePolicy.defaultPolicy,
      dnsResolver: dns,
      transport: slowTransport,
      domExtractor: DeterministicDOMExtractor(),
      publicKeyProvider: FileInboxPublicKeyProvider(publicKeyURL: publicKeyUrl),
      inboxDirectory: inboxDir,
      clock: FixedClock(fixedEpochMs: 1_763_600_200_000)
    )

    let url = try XCTUnwrap(URL(string: "https://www.reddit.com/r/swift/comments/slow"))
    let outcome = try await coordinator.processSharedURL(url)
    guard case .deliveredDeferredLoginURL(let envelopeURL, let domain, let reason) = outcome else {
      XCTFail("Expected timeout downgrade to deliveredDeferredLoginURL")
      return
    }
    XCTAssertEqual(domain, "www.reddit.com")
    XCTAssertEqual(reason, .publicGrabTimedOut)

    let sealed = try JSONDecoder().decode(
      SealedInboxEnvelope.self, from: Data(contentsOf: envelopeURL))
    let opened = try InboxEnvelopeCrypto.open(
      envelope: sealed, recipientPrivateKeyRaw: keys.privateKeyRaw)
    XCTAssertEqual(
      opened,
      .deferredLoginRequiredUrl(
        url: "https://www.reddit.com/r/swift/comments/slow",
        sourceDomain: "www.reddit.com"
      )
    )
  }

  func testStrongLoginDomainDeliversDeferredEnvelopeWithoutFetchingAndSsrfIsRejected() async throws
  {
    let inboxDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_share_login_\(UUID().uuidString)")
    let publicKeyUrl = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_pub_login_\(UUID().uuidString).bin")
    defer {
      try? FileManager.default.removeItem(at: inboxDir)
      try? FileManager.default.removeItem(at: publicKeyUrl)
    }

    let keys = InboxEnvelopeCrypto.generateKeyPair()
    try keys.publicKeyRaw.write(to: publicKeyUrl)

    let dns = StubDNSResolver(ipsByHost: [
      "www.zhihu.com": ["104.16.132.229"],
      "internal.local": ["10.0.0.5"],
    ])
    let transport = StubPinnedTransport(statusCode: 500)
    let coordinator = ShareExtensionGrabCoordinator(
      config: IngestionRuntimeConfig(),
      publicPolicy: PublicSourcePolicy.defaultPolicy,
      dnsResolver: dns,
      transport: transport,
      domExtractor: DeterministicDOMExtractor(),
      publicKeyProvider: FileInboxPublicKeyProvider(publicKeyURL: publicKeyUrl),
      inboxDirectory: inboxDir,
      clock: FixedClock(fixedEpochMs: 1_763_600_300_000)
    )

    let loginUrl = try XCTUnwrap(URL(string: "https://www.zhihu.com/question/12345"))
    let outcome = try await coordinator.processSharedURL(loginUrl)
    guard case .deliveredDeferredLoginURL(_, let domain, let reason) = outcome else {
      XCTFail("Expected login-required domain to defer without network grab")
      return
    }
    XCTAssertEqual(domain, "www.zhihu.com")
    XCTAssertEqual(reason, .loginRequiredOrDynamicSource)

    // SSRF internal URL MUST fail and MUST NOT deliver any envelope
    let ssrfUrl = try XCTUnwrap(URL(string: "https://internal.local/admin"))
    do {
      _ = try await coordinator.processSharedURL(ssrfUrl)
      XCTFail("Expected SSRF URL to be rejected before deferring")
    } catch is OutboundSecurityError {
      let files = try FileManager.default.contentsOfDirectory(atPath: inboxDir.path)
      XCTAssertEqual(files.count, 1)
    }
  }

  func testHttp403LoginWallDowngradesAndRuntimeParamsConfigLoadsAccurately() async throws {
    let runtimeJson = """
      {
        "ingestion": {
          "n_pre_posts": 3,
          "c_batch_comments": 70,
          "n_redir_max": 3,
          "b_max_bytes": 5242880,
          "tau_lineage": 0.85,
          "ext_grab_timeout_ms": 2500
        },
        "client_limits": {
          "ext_ram_max_bytes": 15728640,
          "bg_ram_max_bytes": 83886080
        }
      }
      """
    let loadedConfig = try IngestionRuntimeConfig.load(
      fromRuntimeParamsData: Data(runtimeJson.utf8))
    XCTAssertEqual(loadedConfig.nPrePosts, 3)
    XCTAssertEqual(loadedConfig.cBatchComments, 70)
    XCTAssertEqual(loadedConfig.nRedirMax, 3)
    XCTAssertEqual(loadedConfig.bMaxBytes, 5_242_880)
    XCTAssertEqual(loadedConfig.tauLineage, 0.85, accuracy: 0.0001)
    XCTAssertEqual(loadedConfig.extGrabTimeoutMs, 2500)

    let inboxDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_share_403_\(UUID().uuidString)")
    let publicKeyUrl = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_pub_403_\(UUID().uuidString).bin")
    defer {
      try? FileManager.default.removeItem(at: inboxDir)
      try? FileManager.default.removeItem(at: publicKeyUrl)
    }

    let keys = InboxEnvelopeCrypto.generateKeyPair()
    try keys.publicKeyRaw.write(to: publicKeyUrl)

    let dns = StubDNSResolver(ipsByHost: ["www.reddit.com": ["151.101.65.140"]])
    let coordinator = ShareExtensionGrabCoordinator(
      config: loadedConfig,
      publicPolicy: PublicSourcePolicy.defaultPolicy,
      dnsResolver: dns,
      transport: StubPinnedTransport(statusCode: 403),
      domExtractor: DeterministicDOMExtractor(),
      publicKeyProvider: FileInboxPublicKeyProvider(publicKeyURL: publicKeyUrl),
      inboxDirectory: inboxDir,
      clock: FixedClock(fixedEpochMs: 1_763_600_350_000)
    )
    let url = try XCTUnwrap(URL(string: "https://www.reddit.com/r/private/comments/1"))
    let outcome = try await coordinator.processSharedURL(url)
    guard case .deliveredDeferredLoginURL(_, _, let reason) = outcome else {
      XCTFail("Expected HTTP 403 login wall to downgrade to deferred envelope")
      return
    }
    XCTAssertEqual(reason, .publicGrabRequiresWebFallback)

    // Missing App Groups public key fails without SQLite/Keychain access
    let missingPubUrl = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_missing_pub_\(UUID().uuidString).bin")
    let brokenKeyCoordinator = ShareExtensionGrabCoordinator(
      config: loadedConfig,
      publicPolicy: PublicSourcePolicy.defaultPolicy,
      dnsResolver: dns,
      transport: StubPinnedTransport(statusCode: 200, body: Data("<html>ok</html>".utf8)),
      domExtractor: DeterministicDOMExtractor(),
      publicKeyProvider: FileInboxPublicKeyProvider(publicKeyURL: missingPubUrl),
      inboxDirectory: inboxDir,
      clock: FixedClock(fixedEpochMs: 1_763_600_360_000)
    )
    do {
      _ = try await brokenKeyCoordinator.processSharedURL(url)
      XCTFail("Expected missing App Groups public key error")
    } catch StorageSecurityError.encryptionKeyUnavailable {
      // expected
    }
  }
}
