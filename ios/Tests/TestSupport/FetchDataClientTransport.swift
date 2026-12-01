import ConvergedAPI
import Foundation
import HTTPTypes
import OpenAPIRuntime

@testable import PostCommentsReader

/// Test doubles of `StreamingHttpTransport` stub `fetchData`. Production clients run on the
/// official `URLSessionTransport` over the pinned session (ADR 0011); doubles get this test-only
/// `ClientTransport` instead, which hands each request to the double's `fetchData`, so the doubles
/// still see the exact path, headers and signed body bytes the generated client sends, and the
/// shared contract fixtures still drive the real generated decoders.
extension StreamingHttpTransport {
  func generatedClientTransport(streamingBodies: Bool) -> any ConvergedClientTransport {
    FetchDataClientTransport(transport: self)
  }
}

struct FetchDataClientTransport: ClientTransport {
  private static let maxRequestBodyBytes = 1_048_576
  let transport: any StreamingHttpTransport

  func send(_ request: HTTPRequest, body: HTTPBody?, baseURL: URL, operationID: String)
    async throws -> (HTTPResponse, HTTPBody?)
  {
    // Join as strings: keeps any path prefix on the base URL and the generator's percent-encoding
    // of path parameters (`appendingPathComponent` would encode `%` a second time).
    let base =
      baseURL.absoluteString.hasSuffix("/")
      ? String(baseURL.absoluteString.dropLast()) : baseURL.absoluteString
    guard let path = request.path, let url = URL(string: base + path) else {
      throw URLError(.badURL)
    }
    var headers: [String: String] = [:]
    for field in request.headerFields {
      headers[field.name.rawName] = field.value
    }
    let requestData: Data? =
      if let body {
        try await Data(collecting: body, upTo: Self.maxRequestBodyBytes)
      } else {
        nil
      }
    let (statusCode, data) = try await transport.fetchData(
      url: url, method: request.method.rawValue, headers: headers, body: requestData)
    // `fetchData` does not surface response headers: answer in the media type the operation asked
    // for (JSON, or octet-stream for binary downloads).
    var responseHeaders = HTTPFields()
    responseHeaders[.contentType] = request.headerFields[.accept] ?? "application/json"
    return (
      HTTPResponse(status: .init(code: statusCode), headerFields: responseHeaders), HTTPBody(data)
    )
  }
}
