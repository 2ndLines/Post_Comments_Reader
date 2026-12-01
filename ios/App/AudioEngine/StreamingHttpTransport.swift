import ConvergedAPI
import Foundation
import SharedKit

public protocol StreamingHttpTransport: Sendable {
  func fetchData(url: URL, method: String, headers: [String: String], body: Data?) async throws
    -> (statusCode: Int, data: Data)
  func openSseStream(url: URL, headers: [String: String], body: Data) async
    -> AsyncThrowingStream<Data, Error>
  /// The transport the generated OpenAPI client runs on (ADR 0011). Production transports return
  /// the official `URLSessionTransport` over their own SPKI-pinned session; test doubles supply
  /// theirs from the test targets.
  func generatedClientTransport(streamingBodies: Bool) -> any ConvergedClientTransport
}

public final class SpkiPinnedSessionDelegate: NSObject, URLSessionDelegate, Sendable {
  private let evaluator: SpkiPinningEvaluator
  private let region: RegionCode

  public init(evaluator: SpkiPinningEvaluator, region: RegionCode) {
    self.evaluator = evaluator
    self.region = region
    super.init()
  }

  public func urlSession(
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
    let result = evaluator.evaluate(
      serverTrust: serverTrust,
      host: challenge.protectionSpace.host,
      region: region
    )
    switch result {
    case .trusted:
      completionHandler(.useCredential, URLCredential(trust: serverTrust))
    case .rejected:
      completionHandler(.cancelAuthenticationChallenge, nil)
    }
  }
}

/// TLS 1.3 + SPKI-pinned URLSession streaming transport.
public actor URLSessionStreamingTransport: StreamingHttpTransport {
  private let session: URLSession

  /// The pinned session, shared with the generated client so its requests keep the same pinning.
  public nonisolated var generatedClientSession: URLSession { session }

  public nonisolated func generatedClientTransport(streamingBodies: Bool)
    -> any ConvergedClientTransport
  {
    // Same session as `generatedClientSession`, which the pinning tests inspect.
    ConvergedAPIClientFactory.transport(
      session: generatedClientSession, streamingBodies: streamingBodies)
  }

  public init(evaluator: SpkiPinningEvaluator, region: RegionCode) {
    let config = URLSessionConfiguration.ephemeral
    config.tlsMinimumSupportedProtocolVersion = .TLSv13
    config.waitsForConnectivity = false
    let delegate = SpkiPinnedSessionDelegate(evaluator: evaluator, region: region)
    self.session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
  }

  public func fetchData(url: URL, method: String, headers: [String: String], body: Data?)
    async throws -> (statusCode: Int, data: Data)
  {
    var request = URLRequest(url: url)
    request.httpMethod = method
    request.httpBody = body
    for (key, value) in headers {
      request.setValue(value, forHTTPHeaderField: key)
    }
    let (data, response) = try await session.data(for: request)
    guard let http = response as? HTTPURLResponse else {
      throw AudioEngineError.invalidServerResponse(reason: "Non-HTTP response")
    }
    return (http.statusCode, data)
  }

  public func openSseStream(url: URL, headers: [String: String], body: Data)
    -> AsyncThrowingStream<Data, Error>
  {
    let activeSession = session
    return AsyncThrowingStream { continuation in
      let task = Task {
        do {
          var request = URLRequest(url: url)
          request.httpMethod = "POST"
          request.httpBody = body
          request.setValue("application/json", forHTTPHeaderField: "Content-Type")
          request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
          for (key, value) in headers {
            request.setValue(value, forHTTPHeaderField: key)
          }
          let (bytes, response) = try await activeSession.bytes(for: request)
          guard let http = response as? HTTPURLResponse else {
            throw AudioEngineError.invalidServerResponse(reason: "Missing HTTP response")
          }
          if http.statusCode != 200 {
            throw Self.mapHttpStatusError(statusCode: http.statusCode)
          }
          var chunk = Data()
          for try await byte in bytes {
            chunk.append(byte)
            if byte == 0x0A {
              continuation.yield(chunk)
              chunk.removeAll(keepingCapacity: true)
            }
          }
          if !chunk.isEmpty { continuation.yield(chunk) }
          continuation.finish()
        } catch {
          continuation.finish(throwing: error)
        }
      }
      continuation.onTermination = { _ in task.cancel() }
    }
  }

  private static func mapHttpStatusError(statusCode: Int) -> AudioEngineError {
    switch statusCode {
    case 402: return .quotaExhaustedUpgradeRequired
    case 403: return .tierUpgradeRequired
    case 429: return .dailyFupExceeded
    default:
      return .httpError(
        statusCode: statusCode,
        errorCode: "HTTP_\(statusCode)",
        message: "Server rejected stream",
        traceId: ""
      )
    }
  }
}
