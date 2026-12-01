import ConvergedAPI
import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

/// `HTTPErrorMiddleware` hands a declared error status with an `ApiError` body to the generated
/// `Output`; anything else stays a thrown `ConvergedHTTPError` (ADR 0011). Driven through the real
/// generated client and middleware over the test-only transport.
struct ConvergedAPIDeclaredErrorComponentTests {
  private static let latestPath = ConvergedApiRoute.accountDataExportLatest.rawValue
  private static let notFoundJson =
    #"{"error_code":"RESOURCE_NOT_FOUND","message":"No data export request found","trace_id":"tr_1"}"#

  private func makeClient(_ transport: FixtureTransport) throws -> Client {
    ConvergedAPIClientFactory.makeClient(
      serverURL: try #require(URL(string: "http://127.0.0.1:8787")),
      accessToken: "test-token", regionCode: "CN",
      transport: FetchDataClientTransport(transport: transport))
  }

  @Test func `Declared status with an ApiError body reaches the generated Output case`()
    async throws
  {
    let transport = FixtureTransport()
    await transport.serve(path: Self.latestPath, status: 404, json: Self.notFoundJson)

    let output = try await makeClient(transport).accountDataExportLatest()

    guard case .notFound(let response) = output else {
      Issue.record("expected .notFound, got \(output)")
      return
    }
    #expect(try response.body.json.errorCode == .resourceNotFound)
    #expect(output.errorResponse?.statusCode == 404)
  }

  @Test func `Failure of a declared case keeps the status and the ApiError body`() async throws {
    let transport = FixtureTransport()
    await transport.serve(path: Self.latestPath, status: 404, json: Self.notFoundJson)

    let output = try await makeClient(transport).accountDataExportLatest()

    guard case .http(let statusCode, let body) = output.failure else {
      Issue.record("expected an HTTP failure, got \(output.failure)")
      return
    }
    #expect(statusCode == 404)
    let decoded = try JSONDecoder().decode(Components.Schemas.ApiError.self, from: body)
    #expect(decoded.errorCode == .resourceNotFound)
  }

  @Test(arguments: [
    (status: 404, json: "{}"),
    (status: 404, json: "<html>gateway</html>"),
    (status: 503, json: #"{"error_code":"SERVICE_UNAVAILABLE","message":"down","trace_id":"t"}"#),
  ])
  func `Undeclared statuses and non-ApiError bodies stay thrown errors`(
    status: Int, json: String
  ) async throws {
    let transport = FixtureTransport()
    await transport.serve(path: Self.latestPath, status: status, json: json)

    do {
      let output = try await makeClient(transport).accountDataExportLatest()
      Issue.record("expected a thrown error, got \(output)")
    } catch {
      guard case .http(let statusCode, _) = ConvergedCallFailure(error) else {
        Issue.record("expected an HTTP failure, got \(error)")
        return
      }
      #expect(statusCode == status)
    }
  }
}
