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

/// Adds the region header every route requires, and the session credentials when signed in.
struct SessionHeadersMiddleware: ClientMiddleware {
  /// `nil` for the unauthenticated sign-in routes.
  let accessToken: String?
  let regionCode: String

  func intercept(
    _ request: HTTPRequest,
    body: HTTPBody?,
    baseURL: URL,
    operationID: String,
    next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
  ) async throws -> (HTTPResponse, HTTPBody?) {
    var request = request
    if let accessToken {
      request.headerFields[.authorization] = "Bearer \(accessToken)"
    }
    request.headerFields[.accept] = "application/json"
    if let regionField = HTTPField.Name("X-Region-Code") {
      request.headerFields[regionField] = regionCode
    }
    return try await next(request, body, baseURL)
  }
}

/// A non-2xx response, with its raw body so each service keeps its own error mapping.
public struct ConvergedHTTPError: Error, Sendable, Equatable {
  public let statusCode: Int
  public let body: Data
}

/// How a call through the generated client failed.
public enum ConvergedCallFailure: Error, Sendable {
  /// The server answered with a non-2xx status.
  case http(statusCode: Int, body: Data)
  /// The request did not complete (connectivity, TLS pinning, cancellation).
  case transport(any Error)
  /// A 2xx body did not match the contract.
  case decoding(any Error)

  /// Classifies an error thrown by a generated `Client` call. `ClientError` wraps errors raised by
  /// middlewares and the transport, so the underlying error decides the case.
  public init(_ error: any Error) {
    let underlying = (error as? ClientError)?.underlyingError ?? error
    if let http = underlying as? ConvergedHTTPError {
      self = .http(statusCode: http.statusCode, body: http.body)
    } else if underlying is DecodingError {
      self = .decoding(underlying)
    } else {
      self = .transport(underlying)
    }
  }
}

/// Turns every non-2xx response into `ConvergedHTTPError`, so callers never branch on the
/// per-operation output enums for failures.
struct HTTPErrorMiddleware: ClientMiddleware {
  private static let maxErrorBodyBytes = 65_536

  func intercept(
    _ request: HTTPRequest,
    body: HTTPBody?,
    baseURL: URL,
    operationID: String,
    next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
  ) async throws -> (HTTPResponse, HTTPBody?) {
    let (response, responseBody) = try await next(request, body, baseURL)
    guard response.status.kind != .successful else { return (response, responseBody) }
    let data: Data =
      if let responseBody {
        try await Data(collecting: responseBody, upTo: Self.maxErrorBodyBytes)
      } else {
        Data()
      }
    throw ConvergedHTTPError(statusCode: response.status.code, body: data)
  }
}

public enum ConvergedAPIClientFactory {
  /// Builds a client for one region. `serverURL` is the regional base URL without the `/v3` prefix;
  /// operation paths in the generated client already carry it. A non-2xx response throws
  /// `ConvergedHTTPError`; classify caught errors with `ConvergedCallFailure(_:)`.
  public static func makeClient(
    serverURL: URL,
    accessToken: String?,
    regionCode: String,
    fetch: @escaping ConvergedDataFetch
  ) -> Client {
    Client(
      serverURL: serverURL,
      transport: DataFetchClientTransport(fetch: fetch),
      middlewares: [
        HTTPErrorMiddleware(),
        SessionHeadersMiddleware(accessToken: accessToken, regionCode: regionCode),
      ]
    )
  }
}
