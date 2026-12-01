import Foundation
import HTTPTypes
import OpenAPIRuntime
import OpenAPIURLSession

/// The `ClientTransport` protocol under a name app code can use without importing OpenAPIRuntime.
/// Production code passes only `URLSessionTransport` (`ConvergedAPIClientFactory.transport(session:)`);
/// new `ClientTransport` implementations belong in test targets (ADR 0011).
public typealias ConvergedClientTransport = ClientTransport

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
    // The generated client sets each operation's own Accept (JSON or octet-stream); keep it.
    if request.headerFields[.accept] == nil {
      request.headerFields[.accept] = "application/json"
    }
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

  public init(statusCode: Int, body: Data) {
    self.statusCode = statusCode
    self.body = body
  }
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
    if let failure = underlying as? ConvergedCallFailure {
      self = failure
    } else if let http = underlying as? ConvergedHTTPError {
      self = .http(statusCode: http.statusCode, body: http.body)
    } else if underlying is DecodingError {
      self = .decoding(underlying)
    } else {
      self = .transport(underlying)
    }
  }
}

/// A non-2xx `Output` case: a declared error status with its `ApiError` body, or an undocumented
/// status (`error` is `nil`).
public struct ConvergedErrorResponse: Sendable, Equatable {
  public let statusCode: Int
  public let error: Components.Schemas.ApiError?

  public init(_ statusCode: Int, _ error: Components.Schemas.ApiError?) {
    self.statusCode = statusCode
    self.error = error
  }
}

/// A generated operation `Output` (conformances in the generated `ConvergedOperationOutputs*.swift`).
/// Callers switch on the cases they handle and throw `failure` for every other case (ADR 0011).
public protocol ConvergedOperationOutput: Sendable {
  /// The error case this output carries; `nil` for a success case.
  var errorResponse: ConvergedErrorResponse? { get }
}

/// An output the caller treated as a failure although it was a success case.
public struct ConvergedUnexpectedOutputError: Error, Sendable {}

extension ConvergedOperationOutput {
  /// The failure to throw for a case the caller does not handle itself. It keeps the status and
  /// carries the `ApiError` re-encoded as JSON, so status-and-body mappers keep working.
  public var failure: ConvergedCallFailure {
    guard let response = errorResponse else { return .decoding(ConvergedUnexpectedOutputError()) }
    let body = response.error.flatMap { try? JSONEncoder().encode($0) } ?? Data()
    return .http(statusCode: response.statusCode, body: body)
  }
}

/// Passes an error status the operation declares through to the generated `Output` when its body
/// is a valid `ApiError`; every other non-2xx response (undeclared status, or a body that is not an
/// `ApiError`, e.g. a proxy page) becomes `ConvergedHTTPError` (ADR 0011).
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
    let declared =
      ConvergedDeclaredErrors.statusesByOperationID[operationID]?.contains(response.status.code)
      ?? false
    if declared, (try? JSONDecoder().decode(Components.Schemas.ApiError.self, from: data)) != nil {
      var response = response
      response.headerFields[.contentType] = "application/json"
      return (response, HTTPBody(data))
    }
    throw ConvergedHTTPError(statusCode: response.status.code, body: data)
  }
}

/// Produces the HMAC v3 headers for one request: method, path (as sent, including `/v3`) and the
/// exact body bytes. The app passes its `RequestHmacSigner`.
public typealias ConvergedRequestSigner =
  @Sendable (_ method: String, _ path: String, _ body: Data) async -> [String: String]

/// Signs the bytes the transport will actually send: collects the body the generated client
/// serialized, signs it, and forwards the same bytes.
struct RequestSigningMiddleware: ClientMiddleware {
  private static let maxSignedBodyBytes = 1_048_576
  let sign: ConvergedRequestSigner

  func intercept(
    _ request: HTTPRequest,
    body: HTTPBody?,
    baseURL: URL,
    operationID: String,
    next: @Sendable (HTTPRequest, HTTPBody?, URL) async throws -> (HTTPResponse, HTTPBody?)
  ) async throws -> (HTTPResponse, HTTPBody?) {
    guard let path = request.path else { throw URLError(.badURL) }
    let bytes: Data =
      if let body {
        try await Data(collecting: body, upTo: Self.maxSignedBodyBytes)
      } else {
        Data()
      }
    var request = request
    for (name, value) in await sign(request.method.rawValue, path, bytes) {
      if let fieldName = HTTPField.Name(name) {
        request.headerFields[fieldName] = value
      }
    }
    return try await next(request, body == nil ? nil : HTTPBody(bytes), baseURL)
  }
}

/// Reads binary response bodies (`application/octet-stream`) for app code, which does not import
/// OpenAPIRuntime.
public enum ConvergedBinaryBody {
  /// Collects `body`, throwing if it exceeds `maxBytes`.
  public static func data(_ body: HTTPBody, upTo maxBytes: Int) async throws -> Data {
    try await Data(collecting: body, upTo: maxBytes)
  }
}

public enum ConvergedAPIClientFactory {
  /// Builds a client for one region on the official `URLSessionTransport` (ADR 0011). `session` is
  /// the caller's `URLSession`: in production it carries `SpkiPinnedSessionDelegate`, so certificate
  /// pinning and the TLS 1.3 floor stay in that session. `serverURL` is the regional base URL without
  /// the `/v3` prefix; operation paths in the generated client already carry it. A non-2xx response
  /// throws `ConvergedHTTPError`; classify caught errors with `ConvergedCallFailure(_:)`.
  ///
  /// Bodies are buffered: in that mode the session delegate receives the server-trust challenge.
  /// `streamingBodies` exists so `ConvergedAPITransportPinningTests` can check the streaming mode,
  /// which installs its own task delegate; do not enable it in production until that test proves
  /// pinning still applies.
  public static func makeClient(
    serverURL: URL,
    accessToken: String?,
    regionCode: String,
    signRequest: ConvergedRequestSigner? = nil,
    session: URLSession,
    streamingBodies: Bool = false
  ) -> Client {
    makeClient(
      serverURL: serverURL, accessToken: accessToken, regionCode: regionCode,
      signRequest: signRequest,
      transport: transport(session: session, streamingBodies: streamingBodies))
  }

  /// Same client over any transport. Production passes `transport(session:)`; test targets pass
  /// their own double.
  public static func makeClient(
    serverURL: URL,
    accessToken: String?,
    regionCode: String,
    signRequest: ConvergedRequestSigner? = nil,
    transport: any ConvergedClientTransport
  ) -> Client {
    Client(
      serverURL: serverURL,
      transport: transport,
      middlewares: middlewares(
        accessToken: accessToken, regionCode: regionCode, signRequest: signRequest)
    )
  }

  /// The official `URLSessionTransport` over `session`. Bodies are buffered unless
  /// `streamingBodies` is set (see `makeClient(session:)`).
  public static func transport(session: URLSession, streamingBodies: Bool = false)
    -> any ConvergedClientTransport
  {
    let mode: URLSessionTransport.Configuration.HTTPBodyProcessingMode =
      streamingBodies ? .platformDefault : .buffered
    return URLSessionTransport(configuration: .init(session: session, httpBodyProcessingMode: mode))
  }

  private static func middlewares(
    accessToken: String?, regionCode: String, signRequest: ConvergedRequestSigner?
  ) -> [any ClientMiddleware] {
    // Order matters: signing is innermost, so it sees the final headers and the sent body.
    var middlewares: [any ClientMiddleware] = [
      HTTPErrorMiddleware(),
      SessionHeadersMiddleware(accessToken: accessToken, regionCode: regionCode),
    ]
    if let signRequest {
      middlewares.append(RequestSigningMiddleware(sign: signRequest))
    }
    return middlewares
  }
}
