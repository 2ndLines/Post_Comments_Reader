import Foundation
import SharedKit

/// The production network dependencies every service shares: one region-pinned transport, the
/// generated-client provider over it (ADR 0011), the session store and the request signer.
struct ProductionNetworkBundle {
  let config: BffRuntimeConfig
  let transport: any StreamingHttpTransport
  let clients: any ConvergedClientProviding
  let sessionStore: BffSessionStore
  let signer: RequestHmacSigner
}

extension AppServiceContainer {
  static func makeNetworkBundle(
    config: BffRuntimeConfig, keychain: any KeychainStoring
  ) -> ProductionNetworkBundle {
    let sessionStore = BffSessionStore(keychain: keychain, defaultRegion: config.defaultRegion)
    let transport = config.makeStreamingTransport(for: config.defaultRegion)
    let signer = RequestHmacSigner(
      signingKeyProvider: sessionStore, accessTokenProvider: sessionStore)
    return ProductionNetworkBundle(
      config: config, transport: transport,
      clients: GeneratedConvergedClientProvider(config: config, transport: transport),
      sessionStore: sessionStore, signer: signer)
  }
}
