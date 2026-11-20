import Foundation

/// Abstract single-instance web extraction container for deterministic testing and memory-isolated WebKit control.
public protocol WebPageContainerProtocol: Sendable {
  func injectMemoryCookies(_ cookies: [HTTPCookiePayload]) async
  func loadAndExtractHTML(url: URL, timeoutMs: Int) async throws -> String
  func cancelAndTeardown() async
  func purgeWebsiteData() async
}

public protocol WebPageContainerCreating: Sendable {
  func makeContainer() async -> any WebPageContainerProtocol
}
