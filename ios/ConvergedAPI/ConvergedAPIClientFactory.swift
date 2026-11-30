import Foundation
import HTTPTypes
import OpenAPIRuntime

/// Performs one HTTP exchange; the app passes its pinned `StreamingHttpTransport.fetchData`.
public typealias ConvergedDataFetch =
  @Sendable (URL, String, [String: String], Data?) async throws -> (statusCode: Int, data: Data)

/// `ClientTransport` over the app's existing transport, so the generated client keeps certificate
/// pinning and the test doubles that already wrap `fetchData`.
struct DataFetchClientTransport: ClientTransport {
  /// Request bodies of the migrated operations are small JSON documents.
  private static let maxRequestBodyBytes = 1_048_576
  let fetch: ConvergedDataFetch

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
    let (statusCode, data) = try await fetch(url, request.method.rawValue, headers, requestData)
    // `fetchData` does not surface response headers; every migrated operation answers JSON.
    var responseHeaders = HTTPFields()
    responseHeaders[.contentType] = "application/json"
    return (
      HTTPResponse(status: .init(code: statusCode), headerFields: responseHeaders), HTTPBody(data)
    )
  }
}

/// Adds the session credentials and region header every authenticated route requires.
struct SessionHeadersMiddleware: ClientMiddleware {
  let accessToken: String
  let regionCode: String

  func intercept(
    _ request: HTTPRequest,
    body: HTTPBody?,
    baseURL: URL,
    operationID: String,
    next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
  ) async throws -> (HTTPResponse, HTTPBody?) {
    var request = request
    request.headerFields[.authorization] = "Bearer \(accessToken)"
    request.headerFields[.accept] = "application/json"
    if let regionField = HTTPField.Name("X-Region-Code") {
      request.headerFields[regionField] = regionCode
    }
    return try await next(request, body, baseURL)
  }
}

public enum ConvergedAPIClientFactory {
  /// Builds a client for one region. `serverURL` is the regional base URL without the `/v3` prefix;
  /// operation paths in the generated client already carry it.
  public static func makeClient(
    serverURL: URL,
    accessToken: String,
    regionCode: String,
    fetch: @escaping ConvergedDataFetch
  ) -> Client {
    Client(
      serverURL: serverURL,
      transport: DataFetchClientTransport(fetch: fetch),
      middlewares: [SessionHeadersMiddleware(accessToken: accessToken, regionCode: regionCode)]
    )
  }
}
