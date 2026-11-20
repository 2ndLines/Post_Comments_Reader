import Foundation
import ShareExtensionCore
import SharedKit

/// Single-instance foreground-only WebKit extractor enforcing hardware-vaulted cookie injection,
/// private cache domain lock, and immediate background teardown + cache purge (SDD v2.6 Section 3.3).
public actor OnDemandWebKitExtractor {
  private let config: IngestionRuntimeConfig
  private let publicPolicy: PublicSourcePolicy
  private let urlValidator: OutboundURLSecurityValidator
  private let keychain: any KeychainStoring
  private let containerFactory: any WebPageContainerCreating
  private let domExtractor: DeterministicDOMExtractor
  private let webKitGrabTimeoutMs: Int

  private var isForegroundScreenActive = false
  private var activeContainer: (any WebPageContainerProtocol)?
  private var activeTask: Task<CanonicalPost, Error>?
  private var totalCachePurges = 0
  private var totalTeardowns = 0

  public init(
    config: IngestionRuntimeConfig = IngestionRuntimeConfig(),
    publicPolicy: PublicSourcePolicy = .defaultPolicy,
    urlValidator: OutboundURLSecurityValidator = OutboundURLSecurityValidator(),
    keychain: any KeychainStoring,
    containerFactory: any WebPageContainerCreating = SystemWebKitContainerFactory(),
    domExtractor: DeterministicDOMExtractor = DeterministicDOMExtractor(),
    webKitGrabTimeoutMs: Int = 10_000
  ) {
    self.config = config
    self.publicPolicy = publicPolicy
    self.urlValidator = urlValidator
    self.keychain = keychain
    self.containerFactory = containerFactory
    self.domExtractor = domExtractor
    self.webKitGrabTimeoutMs = max(1, webKitGrabTimeoutMs)
  }

  public func activeInstanceCount() -> Int {
    activeContainer == nil ? 0 : 1
  }

  public func cachePurgeCount() -> Int {
    totalCachePurges
  }

  public func teardownCount() -> Int {
    totalTeardowns
  }

  public func setForegroundScreenActive(_ isActive: Bool) async {
    isForegroundScreenActive = isActive
    if !isActive {
      await handleDidEnterBackground()
    }
  }

  public func extractSinglePost(url: URL, sourceDomain: String) async throws -> CanonicalPost {
    let posts = try await extractPrefetchBatch(urls: [url], overrideDomain: sourceDomain)
    guard let first = posts.first else {
      throw IngestError.extractionCancelled
    }
    return first
  }

  public func extractPrefetchBatch(urls: [URL], overrideDomain: String? = nil) async throws
    -> [CanonicalPost]
  {
    guard isForegroundScreenActive else {
      throw IngestError.backgroundExecutionForbidden
    }
    let boundedUrls = Array(urls.prefix(config.nPrePosts))
    if boundedUrls.isEmpty {
      return []
    }

    var results: [CanonicalPost] = []
    do {
      for targetURL in boundedUrls {
        try Task.checkCancellation()
        guard isForegroundScreenActive else {
          throw IngestError.backgroundExecutionForbidden
        }
        let post = try await runSingleContainerExtraction(
          url: targetURL,
          overrideDomain: overrideDomain
        )
        results.append(post)
      }
      await teardownActiveContainerAndPurge()
      return results
    } catch {
      await teardownActiveContainerAndPurge()
      throw error
    }
  }

  public func handleDidEnterBackground() async {
    isForegroundScreenActive = false
    activeTask?.cancel()
    activeTask = nil
    await teardownActiveContainerAndPurge()
  }

  private func runSingleContainerExtraction(url: URL, overrideDomain: String?) async throws
    -> CanonicalPost
  {
    let ticket = try await urlValidator.validateAndIssueTicket(for: url)
    let normalizedDomain = PublicSourcePolicy.normalizeHost(
      overrideDomain ?? ticket.originalHost)

    let container = await acquireSingleContainer()
    let cookies = try await loadMemoryCookies(for: normalizedDomain)
    await container.injectMemoryCookies(cookies)

    let task = Task<CanonicalPost, Error> {
      let html = try await container.loadAndExtractHTML(
        url: url, timeoutMs: self.webKitGrabTimeoutMs)
      try Task.checkCancellation()
      return self.domExtractor.extractPost(
        rawHTML: html,
        sourceURL: url,
        clientCacheDomain: .privateDomain,
        config: self.config
      )
    }
    activeTask = task

    do {
      let post = try await task.value
      activeTask = nil
      guard isForegroundScreenActive else {
        throw IngestError.backgroundExecutionForbidden
      }
      return post
    } catch {
      activeTask = nil
      throw error
    }
  }

  private func acquireSingleContainer() async -> any WebPageContainerProtocol {
    if let existing = activeContainer {
      return existing
    }
    let created = await containerFactory.makeContainer()
    activeContainer = created
    return created
  }

  private func loadMemoryCookies(for domain: String) async throws -> [HTTPCookiePayload] {
    guard let raw = try await keychain.loadSecret(accountKey: "cookie.\(domain)") else {
      return []
    }
    return try JSONDecoder().decode([HTTPCookiePayload].self, from: raw)
  }

  private func teardownActiveContainerAndPurge() async {
    if let container = activeContainer {
      activeContainer = nil
      await container.cancelAndTeardown()
      await container.purgeWebsiteData()
      totalTeardowns += 1
    }
    totalCachePurges += 1
  }
}
