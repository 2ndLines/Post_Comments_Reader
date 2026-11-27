import Foundation

/// Abstract single-instance web extraction container for deterministic testing and memory-isolated WebKit control.
public protocol WebPageContainerProtocol: Sendable {
  var usesNonPersistentDataStore: Bool { get async }
  func injectMemoryCookies(_ cookies: [HTTPCookiePayload]) async
  func extractCookies(forDomain domain: String) async -> [HTTPCookiePayload]
  func loadAndExtractHTML(url: URL, timeoutMs: Int) async throws -> String
  func cancelAndTeardown() async
  func purgeWebsiteData() async
}

extension WebPageContainerProtocol {
  public var usesNonPersistentDataStore: Bool {
    get async { true }
  }

  public func extractCookies(forDomain domain: String) async -> [HTTPCookiePayload] {
    []
  }
}

public protocol WebPageContainerCreating: Sendable {
  func makeContainer() async -> any WebPageContainerProtocol
}

extension IngestError {
  public static var emptyExtractedContent: IngestError { .invalidWebContent }
}
