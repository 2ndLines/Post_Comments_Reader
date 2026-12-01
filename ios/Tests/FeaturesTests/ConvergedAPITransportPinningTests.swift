import ConvergedAPI
import Foundation
import Network
import OpenAPIURLSession
import SharedKit
import Synchronization
import Testing

@testable import PostCommentsReader

/// The generated client runs on the official `URLSessionTransport` over the app's `URLSession`
/// (ADR 0011). Certificate pinning lives in that session's delegate (`SpkiPinnedSessionDelegate`),
/// so these tests drive a real TLS handshake against a loopback server and check, for both body
/// modes, that the session delegate decides server trust:
/// - positive control: a delegate that accepts the self-signed certificate is consulted and the
///   request completes (the server answers 503);
/// - pinning: `SpkiPinnedSessionDelegate` rejects the same server, so the call fails in transport.
/// Without the positive control a rejection would prove nothing: default handling also refuses a
/// self-signed certificate.
@Suite(.serialized, .timeLimit(.minutes(1)))
struct ConvergedAPITransportPinningTests {
  @Test(arguments: [false, true])
  func `Session delegate decides server trust for generated-client requests`(
    streamingBodies: Bool
  ) async throws {
    let server = try await LoopbackTLSServer.start(identity: try LoopbackTLSIdentity.load())
    defer { server.stop() }
    let delegate = AcceptingServerTrustDelegate()
    let session = URLSession(configuration: .ephemeral, delegate: delegate, delegateQueue: nil)
    defer { session.invalidateAndCancel() }

    let failure = try await callAccountMe(
      port: server.port, session: session, streamingBodies: streamingBodies)

    guard case .http(let statusCode, _) = failure else {
      Issue.record("expected the request to reach the server, got \(failure)")
      return
    }
    #expect(statusCode == 503)
    #expect(delegate.serverTrustChallengeCount >= 1)
  }

  @Test(arguments: [false, true])
  func `SPKI-pinned session refuses a server outside the pin set`(streamingBodies: Bool)
    async throws
  {
    let server = try await LoopbackTLSServer.start(identity: try LoopbackTLSIdentity.load())
    defer { server.stop() }
    let configuration = URLSessionConfiguration.ephemeral
    configuration.tlsMinimumSupportedProtocolVersion = .TLSv13
    let session = URLSession(
      configuration: configuration,
      delegate: SpkiPinnedSessionDelegate(evaluator: SpkiPinningEvaluator(), region: .cnRegion),
      delegateQueue: nil)
    defer { session.invalidateAndCancel() }

    let failure = try await callAccountMe(
      port: server.port, session: session, streamingBodies: streamingBodies)

    guard case .transport = failure else {
      Issue.record("expected a transport failure, got \(failure)")
      return
    }
  }

  @Test func `Production transport hands its pinned session to the generated client`() {
    let transport = URLSessionStreamingTransport(
      evaluator: SpkiPinningEvaluator(), region: .cnRegion)
    let session = transport.generatedClientSession
    #expect(session.delegate is SpkiPinnedSessionDelegate)
    #expect(session.configuration.tlsMinimumSupportedProtocolVersion == .TLSv13)
    #expect(transport.generatedClientTransport(streamingBodies: false) is URLSessionTransport)
  }

  private func callAccountMe(port: UInt16, session: URLSession, streamingBodies: Bool)
    async throws -> ConvergedCallFailure
  {
    let serverURL = try #require(URL(string: "https://127.0.0.1:\(port)"))
    let client = ConvergedAPIClientFactory.makeClient(
      serverURL: serverURL, accessToken: "test-token", regionCode: "CN",
      session: session, streamingBodies: streamingBodies)
    do {
      _ = try await client.accountMe()
    } catch {
      return ConvergedCallFailure(error)
    }
    throw LoopbackTLSError.unexpectedSuccess
  }
}

private enum LoopbackTLSError: Error {
  case unexpectedSuccess
  case identityImportFailed(OSStatus)
  case listenerHasNoPort
}

/// Self-signed P-256 certificate for `127.0.0.1` with its key, as PKCS#12 (test-only; no other
/// use). Regenerate with:
/// `openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -keyout k.pem
///  -out c.pem -days 36500 -subj "/CN=127.0.0.1" -addext "subjectAltName=IP:127.0.0.1"` then
/// `openssl pkcs12 -export -inkey k.pem -in c.pem -passout pass:pcr-test -certpbe PBE-SHA1-3DES
///  -keypbe PBE-SHA1-3DES -macalg sha1`.
private enum LoopbackTLSIdentity {
  private static let pkcs12Base64 = [
    "MIIDegIBAzCCAzgGCSqGSIb3DQEHAaCCAykEggMlMIIDITCCAhcGCSqGSIb3DQEHBqCCAggwggIEAgEAMIIB/QYJ",
    "KoZIhvcNAQcBMBwGCiqGSIb3DQEMAQMwDgQIf0iQg1HcqOMCAggAgIIB0OzHtxH/r2V4jjdQD305RkrmGlREXf9G",
    "2WvIA8ka6C1CD1AMyMmgnmwxbeozTgZ5xmZ5Vzuh1aSTf7cmXSP3/BmEt0jAxLFJKVCDW4DQ46a4RJcS1V1Qj0UV",
    "bi6HqppjW36DB39+K6mMMi2x6lmbiOqf/+7pNABgCTWYD/YYdQ4SPXqqA3FWCEvj9ivhyEz1vO8peYM7gzCarrzT",
    "SbulsfxxPNd1YlZeZU3ekQSEq4tT5G2NsIXVJzKv07Cead30AkJBUK3GlN4TkZ9iPdLpD2F3BMfcZudgZMw81Is9",
    "ob/CA8l7WkQSVxzO6HH7fo/vlVRzItHsMIy2S1p2zsjNx+l9m6jxv2+xCZYoIQAGoPTCXCAj8eiY5KJDnZ5SCaHm",
    "RLSxGWLXR4xoY9bPmvyICbIpVDwCVQ5pHVVluNbU4F6Xl4CGhuMbp3wJrUGvyrmG4cS8GM//vpjfXV9zJxp/7vxs",
    "V8nQ5N2iGJuuy8u8rHV2q5VXYUwvMdu4MRaBGzcnyn8tiBHeFA8ArTFvMofrRNsKkaVnG36XeyP1Bq96cv59ma4T",
    "xzK5rw8nLyyo5tQC0Xw1soVjzJ927dphVKWlA2QXglHntoLHpX2G/pfoyeaBMIIBAgYJKoZIhvcNAQcBoIH0BIHx",
    "MIHuMIHrBgsqhkiG9w0BDAoBAqCBtDCBsTAcBgoqhkiG9w0BDAEDMA4ECD7vG7uuWqaDAgIIAASBkATxlZwsRVjR",
    "ip8QyCyFNbY8pEPxddZP+rhK/zFFPATkh0B+WinGYViyFoQHVb3rMavHf8FWTDEr+aLGgcP255MZube3d9yoQeME",
    "WmuaPYXH2pDLsMUUhWYfRvTStBwsqi1LxUGOeZhiKxU2iiRpCBmujfkEZOWEVbJ5lsJQvWHRNU3FiWZs8hVZ6bBk",
    "5xcLKjElMCMGCSqGSIb3DQEJFTEWBBS+lJfraI1UTwtu7TR0TZFsjELRiDA5MCEwCQYFKw4DAhoFAAQUN2Yw4gt0",
    "h/IztKSXUoOc9GAXolUEECQZG/aigI3YIvEIbUydd/8CAggA",
  ].joined()
  private static let passphrase = "pcr-test"

  static func load() throws -> SecIdentity {
    let data = try #require(Data(base64Encoded: pkcs12Base64))
    var items: CFArray?
    let status = SecPKCS12Import(
      data as CFData, [kSecImportExportPassphrase as String: passphrase] as CFDictionary, &items)
    guard status == errSecSuccess else { throw LoopbackTLSError.identityImportFailed(status) }
    let entries = try #require(items as? [[String: Any]])
    let raw = try #require(entries.first?[kSecImportItemIdentity as String])
    let ref = raw as CFTypeRef
    try #require(CFGetTypeID(ref) == SecIdentityGetTypeID())
    return unsafeDowncast(ref, to: SecIdentity.self)
  }
}

/// Counts server-trust challenges and accepts them, so a completed request proves this session
/// delegate was the one asked.
private final class AcceptingServerTrustDelegate: NSObject, URLSessionDelegate, Sendable {
  private let count = Mutex(0)

  var serverTrustChallengeCount: Int { count.withLock { $0 } }

  func urlSession(
    _ session: URLSession,
    didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) {
    guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
      let serverTrust = challenge.protectionSpace.serverTrust
    else {
      completionHandler(.performDefaultHandling, nil)
      return
    }
    count.withLock { $0 += 1 }
    completionHandler(.useCredential, URLCredential(trust: serverTrust))
  }
}

/// Resumes a continuation at most once from a callback that may fire repeatedly.
private final class OnceGate: Sendable {
  private let claimed = Mutex(false)

  func claim() -> Bool {
    claimed.withLock { wasClaimed in
      if wasClaimed { return false }
      wasClaimed = true
      return true
    }
  }
}

/// Loopback TLS server that answers every request with `503` and an empty JSON body.
private struct LoopbackTLSServer: Sendable {
  let listener: NWListener
  let port: UInt16

  static func start(identity: SecIdentity) async throws -> LoopbackTLSServer {
    let tls = NWProtocolTLS.Options()
    let secIdentity = try #require(sec_identity_create(identity))
    sec_protocol_options_set_local_identity(tls.securityProtocolOptions, secIdentity)
    let parameters = NWParameters(tls: tls)
    parameters.requiredInterfaceType = .loopback
    let listener = try NWListener(using: parameters, on: .any)
    let queue = DispatchQueue(label: "pcr.tests.loopback-tls")
    listener.newConnectionHandler = { connection in respond(on: connection, queue: queue) }
    let port: UInt16 = try await withCheckedThrowingContinuation { continuation in
      let gate = OnceGate()
      listener.stateUpdateHandler = { [weak listener] state in
        switch state {
        case .ready:
          guard gate.claim() else { return }
          if let port = listener?.port?.rawValue {
            continuation.resume(returning: port)
          } else {
            continuation.resume(throwing: LoopbackTLSError.listenerHasNoPort)
          }
        case .failed(let error):
          if gate.claim() { continuation.resume(throwing: error) }
        default:
          break
        }
      }
      listener.start(queue: queue)
    }
    return LoopbackTLSServer(listener: listener, port: port)
  }

  func stop() {
    listener.cancel()
  }

  private static func respond(on connection: NWConnection, queue: DispatchQueue) {
    connection.start(queue: queue)
    connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { _, _, _, _ in
      let response =
        "HTTP/1.1 503 Service Unavailable\r\nContent-Type: application/json\r\n"
        + "Content-Length: 2\r\nConnection: close\r\n\r\n{}"
      connection.send(
        content: Data(response.utf8),
        completion: .contentProcessed { _ in connection.cancel() })
    }
  }
}
