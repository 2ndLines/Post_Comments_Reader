import Foundation
import IngestKit
import SharedKit
import XCTest

#if canImport(ShareExtensionCore)
  import ShareExtensionCore
#endif

private actor ScriptedDNSResolver: DNSResolving {
  private var queuesByHost: [String: [[String]]]

  init(queuesByHost: [String: [[String]]]) {
    self.queuesByHost = queuesByHost
  }

  func resolveIPAddresses(for host: String) async throws -> [String] {
    let normalized = host.lowercased()
    guard var queue = queuesByHost[normalized], !queue.isEmpty else {
      return []
    }
    let next = queue.count > 1 ? queue.removeFirst() : queue[0]
    queuesByHost[normalized] = queue
    return next
  }
}

private struct MockTransportStep: Sendable {
  let statusCode: Int
  let headers: [String: String]
  let chunks: [Data]
  let delayMsPerChunk: Int
}

private actor MockPinnedTransport: PinnedEndpointTransporting {
  private(set) var recordedTickets: [PinnedEndpointTicket] = []
  private var steps: [MockTransportStep]

  init(steps: [MockTransportStep]) {
    self.steps = steps
  }

  func sendGET(
    ticket: PinnedEndpointTicket,
    headers: [String: String],
    timeoutMs: Int
  ) async throws -> PinnedTransportStream {
    recordedTickets.append(ticket)
    let step =
      steps.isEmpty
      ? MockTransportStep(statusCode: 200, headers: [:], chunks: [], delayMsPerChunk: 0)
      : steps.removeFirst()
    let stream = AsyncThrowingStream<Data, Error> { continuation in
      let producerTask = Task {
        do {
          for chunk in step.chunks {
            if step.delayMsPerChunk > 0 {
              try await Task.sleep(for: .milliseconds(step.delayMsPerChunk))
            }
            continuation.yield(chunk)
          }
          continuation.finish()
        } catch {
          continuation.finish(throwing: error)
        }
      }
      continuation.onTermination = { _ in
        producerTask.cancel()
      }
    }
    return PinnedTransportStream(
      statusCode: step.statusCode,
      headers: step.headers,
      bodyStream: stream
    )
  }
}

final class SSRFAndBoundedTransportTests: XCTestCase {
  func testSchemePortAndUserInfoValidation() async throws {
    let dns = ScriptedDNSResolver(queuesByHost: [
      "www.reddit.com": [["151.101.65.140"]],
      "public-http.example.org": [["93.184.216.34"]],
    ])
    let policy = PublicSourcePolicy(
      allowedPublicDomains: ["www.reddit.com", "public-http.example.org"],
      explicitHttpPublicDomains: ["public-http.example.org"]
    )
    let validator = OutboundURLSecurityValidator(dnsResolver: dns, publicPolicy: policy)

    let validHttps = try XCTUnwrap(URL(string: "https://www.reddit.com/r/swift/comments/1"))
    let ticketHttps = try await validator.validateAndIssueTicket(for: validHttps)
    XCTAssertEqual(ticketHttps.originalHost, "www.reddit.com")
    XCTAssertEqual(ticketHttps.port, 443)
    XCTAssertEqual(ticketHttps.pinnedIPAddress, "151.101.65.140")

    let validExplicitPort = try XCTUnwrap(URL(string: "https://www.reddit.com:443/r/swift"))
    let ticketExplicit = try await validator.validateAndIssueTicket(for: validExplicitPort)
    XCTAssertEqual(ticketExplicit.port, 443)

    let validRegisteredHttp = try XCTUnwrap(URL(string: "http://public-http.example.org/post/1"))
    let ticketHttp = try await validator.validateAndIssueTicket(for: validRegisteredHttp)
    XCTAssertEqual(ticketHttp.port, 80)

    let disallowedUrls = [
      "http://www.reddit.com/r/swift",
      "https://www.reddit.com:8443/r/swift",
      "https://user:pass@www.reddit.com/r/swift",
      "file:///etc/passwd",
      "ftp://www.reddit.com/file",
      "gopher://127.0.0.1:6379/_INFO",
    ]
    for raw in disallowedUrls {
      let url = try XCTUnwrap(URL(string: raw))
      do {
        _ = try await validator.validateAndIssueTicket(for: url)
        XCTFail("Expected URL rejection for \(raw)")
      } catch {
        // expected OutboundSecurityError
      }
    }
  }

  func testBlocksLoopbackPrivateMetadataCgnatUlaAndMappedIPv6() async throws {
    let blockedIPs = [
      "127.0.0.1",
      "127.255.255.254",
      "0.0.0.0",
      "10.0.0.1",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.10",
      "169.254.169.254",
      "100.64.0.1",
      "100.127.255.254",
      "224.0.0.1",
      "240.0.0.1",
      "::1",
      "::",
      "fe80::1",
      "fe80::1%en0",
      "fc00::1",
      "fd00:ec2::254",
      "ff02::1",
      "::ffff:127.0.0.1",
      "::ffff:169.254.169.254",
      "::ffff:10.0.0.1",
      "64:ff9b::10.0.0.1",
      "2002:7f00:0001::1",
    ]

    for ip in blockedIPs {
      let dns = ScriptedDNSResolver(queuesByHost: ["target.example.com": [[ip]]])
      let validator = OutboundURLSecurityValidator(dnsResolver: dns)
      let url = try XCTUnwrap(URL(string: "https://target.example.com/path"))
      do {
        _ = try await validator.validateAndIssueTicket(for: url)
        XCTFail("Expected SSRF block for resolved IP \(ip)")
      } catch OutboundSecurityError.blockedNonPublicAddress {
        // expected
      }
    }

    // Mixed resolution containing one public and one loopback IP MUST be blocked
    let mixedDns = ScriptedDNSResolver(queuesByHost: [
      "mixed.example.com": [["93.184.216.34", "127.0.0.1"]]
    ])
    let mixedValidator = OutboundURLSecurityValidator(dnsResolver: mixedDns)
    let mixedUrl = try XCTUnwrap(URL(string: "https://mixed.example.com/post"))
    do {
      _ = try await mixedValidator.validateAndIssueTicket(for: mixedUrl)
      XCTFail("Expected mixed DNS result with loopback IP to be blocked")
    } catch OutboundSecurityError.blockedNonPublicAddress {
      // expected
    }

    // Obfuscated literal hosts (decimal/hex/octal) and non-blocked boundary 172.15.x / 172.32.x
    let obfuscatedUrls = [
      "https://127.0.0.1/admin",
      "https://[::1]/admin",
      "https://169.254.169.254/latest/meta-data/",
      "https://2130706433/",
      "https://0x7f000001/",
      "https://0177.0.0.1/",
    ]
    let emptyDns = ScriptedDNSResolver(queuesByHost: [:])
    let literalValidator = OutboundURLSecurityValidator(dnsResolver: emptyDns)
    for raw in obfuscatedUrls {
      let url = try XCTUnwrap(URL(string: raw))
      do {
        _ = try await literalValidator.validateAndIssueTicket(for: url)
        XCTFail("Expected literal SSRF block for \(raw)")
      } catch {
        // expected OutboundSecurityError
      }
    }

    let boundaryDns = ScriptedDNSResolver(queuesByHost: [
      "edge-a.example.com": [["172.15.255.254"]],
      "edge-b.example.com": [["172.32.0.1"]],
      "v6.example.com": [["2606:4700:4700::1111"]],
    ])
    let boundaryValidator = OutboundURLSecurityValidator(dnsResolver: boundaryDns)
    for host in ["edge-a.example.com", "edge-b.example.com", "v6.example.com"] {
      let url = try XCTUnwrap(URL(string: "https://\(host)/ok"))
      let ticket = try await boundaryValidator.validateAndIssueTicket(for: url)
      XCTAssertFalse(ticket.pinnedIPAddress.isEmpty)
    }
  }

  func testRedirectDnsRebindingBlockedAndPinnedTicketUsed() async throws {
    let dns = ScriptedDNSResolver(queuesByHost: [
      "rebind.example.com": [["93.184.216.34"], ["169.254.169.254"]]
    ])
    let validator = OutboundURLSecurityValidator(dnsResolver: dns)
    let transport = MockPinnedTransport(steps: [
      MockTransportStep(
        statusCode: 302,
        headers: ["Location": "https://rebind.example.com/metadata"],
        chunks: [],
        delayMsPerChunk: 0
      ),
      MockTransportStep(
        statusCode: 200,
        headers: [:],
        chunks: [Data("secret".utf8)],
        delayMsPerChunk: 0
      ),
    ])
    let client = BoundedHTTPClient(
      config: IngestionRuntimeConfig(nRedirMax: 3, bMaxBytes: 1024, extGrabTimeoutMs: 2500),
      urlValidator: validator,
      transport: transport
    )
    let startUrl = try XCTUnwrap(URL(string: "https://rebind.example.com/start"))

    do {
      _ = try await client.fetch(url: startUrl)
      XCTFail("Expected DNS rebinding across redirect to be blocked")
    } catch OutboundSecurityError.blockedNonPublicAddress {
      let tickets = await transport.recordedTickets
      XCTAssertEqual(tickets.count, 1)
      XCTAssertEqual(tickets[0].pinnedIPAddress, "93.184.216.34")
      XCTAssertEqual(tickets[0].originalHost, "rebind.example.com")
    }
  }

  func testRedirectLimitEnforcedAtNRedirMax() async throws {
    let dns = ScriptedDNSResolver(queuesByHost: [
      "www.reddit.com": [["151.101.65.140"]]
    ])
    let validator = OutboundURLSecurityValidator(dnsResolver: dns)
    let redirectStep = MockTransportStep(
      statusCode: 302,
      headers: ["Location": "https://www.reddit.com/hop"],
      chunks: [],
      delayMsPerChunk: 0
    )
    let okStep = MockTransportStep(
      statusCode: 200,
      headers: [:],
      chunks: [Data("<html><body>ok</body></html>".utf8)],
      delayMsPerChunk: 0
    )

    // Exactly 3 redirects succeeds
    let transportAllow = MockPinnedTransport(steps: [
      redirectStep, redirectStep, redirectStep, okStep,
    ])
    let clientAllow = BoundedHTTPClient(
      config: IngestionRuntimeConfig(nRedirMax: 3, bMaxBytes: 4096, extGrabTimeoutMs: 2500),
      urlValidator: validator,
      transport: transportAllow
    )
    let response = try await clientAllow.fetch(
      url: try XCTUnwrap(URL(string: "https://www.reddit.com/start")))
    XCTAssertEqual(response.statusCode, 200)
    XCTAssertEqual(response.redirectCount, 3)

    // 4th redirect exceeds n_redir_max = 3
    let transportDeny = MockPinnedTransport(steps: [
      redirectStep, redirectStep, redirectStep, redirectStep, okStep,
    ])
    let clientDeny = BoundedHTTPClient(
      config: IngestionRuntimeConfig(nRedirMax: 3, bMaxBytes: 4096, extGrabTimeoutMs: 2500),
      urlValidator: validator,
      transport: transportDeny
    )
    do {
      _ = try await clientDeny.fetch(
        url: try XCTUnwrap(URL(string: "https://www.reddit.com/start")))
      XCTFail("Expected redirect limit exceeded error")
    } catch OutboundSecurityError.redirectLimitExceeded(let maxRedirects) {
      XCTAssertEqual(maxRedirects, 3)
    }
  }

  func testStreamingResponseSizeCircuitBreaker() async throws {
    let dns = ScriptedDNSResolver(queuesByHost: [
      "www.reddit.com": [["151.101.65.140"]]
    ])
    let validator = OutboundURLSecurityValidator(dnsResolver: dns)

    // Case 1: Content-Length header exceeds b_max_bytes immediately
    let headerOversizeTransport = MockPinnedTransport(steps: [
      MockTransportStep(
        statusCode: 200,
        headers: ["Content-Length": "2048"],
        chunks: [Data(repeating: 0x41, count: 64)],
        delayMsPerChunk: 0
      )
    ])
    let headerClient = BoundedHTTPClient(
      config: IngestionRuntimeConfig(nRedirMax: 3, bMaxBytes: 1024, extGrabTimeoutMs: 2500),
      urlValidator: validator,
      transport: headerOversizeTransport
    )
    do {
      _ = try await headerClient.fetch(
        url: try XCTUnwrap(URL(string: "https://www.reddit.com/large")))
      XCTFail("Expected header Content-Length overflow rejection")
    } catch OutboundSecurityError.responseSizeLimitExceeded(let maxBytes) {
      XCTAssertEqual(maxBytes, 1024)
    }

    // Case 2: Chunked streaming without Content-Length aborts as soon as cumulative bytes > bMaxBytes
    let chunkedOverflowTransport = MockPinnedTransport(steps: [
      MockTransportStep(
        statusCode: 200,
        headers: [:],
        chunks: [
          Data(repeating: 0x41, count: 600),
          Data(repeating: 0x42, count: 600),
        ],
        delayMsPerChunk: 0
      )
    ])
    let chunkClient = BoundedHTTPClient(
      config: IngestionRuntimeConfig(nRedirMax: 3, bMaxBytes: 1024, extGrabTimeoutMs: 2500),
      urlValidator: validator,
      transport: chunkedOverflowTransport
    )
    do {
      _ = try await chunkClient.fetch(
        url: try XCTUnwrap(URL(string: "https://www.reddit.com/stream")))
      XCTFail("Expected streaming byte limit overflow rejection")
    } catch OutboundSecurityError.responseSizeLimitExceeded(let maxBytes) {
      XCTAssertEqual(maxBytes, 1024)
    }
  }

  func testHttpWireParserBuildsSniHostHeaderAndDecodesChunkedFrames() throws {
    let ticket = PinnedEndpointTicket(
      originalURL: try XCTUnwrap(URL(string: "https://www.reddit.com/r/swift?sort=top")),
      scheme: "https",
      originalHost: "www.reddit.com",
      port: 443,
      pinnedIPAddress: "151.101.65.140",
      allValidatedIPs: ["151.101.65.140"]
    )
    let reqString = String(
      decoding: HTTPWireParser.buildGETRequestData(ticket: ticket, extraHeaders: [:]),
      as: UTF8.self)
    XCTAssertTrue(reqString.contains("GET /r/swift?sort=top HTTP/1.1\r\n"))
    XCTAssertTrue(reqString.contains("Host: www.reddit.com\r\n"))

    let rawResponse = Data(
      "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nContent-Type: text/html\r\n\r\n5\r\nHello\r\n6\r\n World\r\n0\r\n\r\n"
        .utf8)
    let head = try XCTUnwrap(HTTPWireParser.parseHead(from: rawResponse))
    XCTAssertEqual(head.statusCode, 200)
    XCTAssertTrue(head.isChunked)
    var decoder = ChunkedBodyDecoder()
    let body = try decoder.append(head.bodyPrefix)
    XCTAssertTrue(decoder.isFinished)
    XCTAssertEqual(String(decoding: body, as: UTF8.self), "Hello World")
  }

  func testAllowsTunFakeIpForPublicDomainsWhileBlockingLiteralPrivateAndLocalHosts() async throws {
    let fakeIpDns = ScriptedDNSResolver(queuesByHost: [
      "news.ycombinator.com": [["198.18.4.136"]],
      "www.v2ex.com": [["198.18.4.249"]],
      "printer.local": [["198.18.4.55"]],
    ])
    let validator = OutboundURLSecurityValidator(dnsResolver: fakeIpDns)

    let hnUrl = try XCTUnwrap(URL(string: "https://news.ycombinator.com/item?id=42000000"))
    let hnTicket = try await validator.validateAndIssueTicket(for: hnUrl)
    XCTAssertEqual(hnTicket.originalHost, "news.ycombinator.com")
    XCTAssertEqual(hnTicket.pinnedIPAddress, "198.18.4.136")

    // Literal 198.18.x.x, HTTP loopback 127.0.0.1, and .local hostnames MUST stay blocked.
    for raw in [
      "https://198.18.4.136/item",
      "http://127.0.0.1/test",
      "https://printer.local/post",
      "https://localhost/admin",
    ] {
      let url = try XCTUnwrap(URL(string: raw))
      do {
        _ = try await validator.validateAndIssueTicket(for: url)
        XCTFail("Expected non-public block for \(raw)")
      } catch OutboundSecurityError.blockedNonPublicAddress {
        // expected
      }
    }
  }
}
