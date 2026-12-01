import Foundation
import Testing

@testable import PostCommentsReader

/// A `StreamingHttpTransport` for services whose generated-client calls go through an injected
/// `StubConvergedClients`: any request that still reaches the network layer records an issue.
actor NoNetworkTransport: StreamingHttpTransport {
  struct UnexpectedRequest: Error {}

  func fetchData(url: URL, method: String, headers: [String: String], body: Data?)
    async throws -> (statusCode: Int, data: Data)
  {
    Issue.record("unexpected \(method) \(url.path) through the transport")
    throw UnexpectedRequest()
  }

  func openSseStream(url: URL, headers: [String: String], body: Data)
    -> AsyncThrowingStream<Data, Error>
  {
    Issue.record("unexpected SSE request to \(url.path) through the transport")
    return AsyncThrowingStream { $0.finish(throwing: UnexpectedRequest()) }
  }
}
