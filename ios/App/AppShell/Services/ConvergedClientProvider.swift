import ConvergedAPI
import Foundation
import SharedKit

/// Supplies the generated client each service calls (ADR 0011). Services depend on `any APIProtocol`
/// through this provider: production returns `Client` on the pinned `URLSessionTransport`; tests
/// inject doubles. A client is built per call because the region and the access token change.
protocol ConvergedClientProviding: Sendable {
  /// Client for `region`; `accessToken` is `nil` for the unauthenticated sign-in routes.
  func client(region: RegionCode, accessToken: String?) -> any APIProtocol
  /// Client for the HMAC v3 routes: `RequestHmacSigner` signs the exact path and body bytes sent.
  func signedClient(
    session: StoredBffSession,
    signer: RequestHmacSigner,
    epochMsProvider: @escaping @Sendable () -> Int64
  ) -> any APIProtocol
}

extension ConvergedClientProviding {
  /// Client for the signed-in account's region, or `nil` when signed out.
  func client(sessionStore: BffSessionStore) async -> (any APIProtocol)? {
    let token = await sessionStore.currentAccessToken()
    guard !token.isEmpty else { return nil }
    return client(region: await sessionStore.currentRegion(), accessToken: token)
  }
}

/// Production provider: the generated `Client` on the transport's `generatedClientTransport`.
struct GeneratedConvergedClientProvider: ConvergedClientProviding {
  let config: BffRuntimeConfig
  let transport: any StreamingHttpTransport

  func client(region: RegionCode, accessToken: String?) -> any APIProtocol {
    makeClient(region: region, accessToken: accessToken, signRequest: nil)
  }

  func signedClient(
    session: StoredBffSession,
    signer: RequestHmacSigner,
    epochMsProvider: @escaping @Sendable () -> Int64
  ) -> any APIProtocol {
    let region = session.homeRegion
    return makeClient(
      region: region, accessToken: session.accessToken,
      signRequest: { method, path, body in
        await signer.signRequestAsync(
          method: method, path: path, region: region, nowEpochMs: epochMsProvider(), body: body)
      })
  }

  private func makeClient(
    region: RegionCode, accessToken: String?, signRequest: ConvergedRequestSigner?
  ) -> Client {
    ConvergedAPIClientFactory.makeClient(
      serverURL: config.makeRouter(for: region).baseURL(), accessToken: accessToken,
      regionCode: region.rawValue, signRequest: signRequest,
      transport: transport.generatedClientTransport(streamingBodies: false))
  }
}
