import Foundation
import ShareExtensionCore
import SharedKit
import os

/// Production `PostCapturing` actor coordinating native-stack background prefetch,
/// foreground-only single-instance WebKit extraction, and ShareExtension inbox consumption.
public actor PostCaptureService: PostCapturing {
  static let logger = Logger(subsystem: "com.pcr.ingest", category: "capture")

  var config: IngestionRuntimeConfig
  let publicPolicy: PublicSourcePolicy
  let urlValidator: OutboundURLSecurityValidator
  let httpClient: BoundedHTTPClient
  let domExtractor: DeterministicDOMExtractor
  let webKitExtractor: OnDemandWebKitExtractor
  let inboxConsumer: InboxConsumerCoordinator?
  let postStore: any EncryptedPostStoring
  let keychain: any KeychainStoring
  let clock: any IngestionClock
  let onPostPersisted: (@Sendable (CanonicalPost, String) async -> Void)?

  var recordsById: [String: CaptureRecord] = [:]
  var recordOrder: [String] = []
  var isForegroundScreenActive = true
  var isBackgroundAudioPlaybackActive = false
  var continuations: [UUID: AsyncStream<[PostCaptureEntry]>.Continuation] = [:]

  public init(
    config: IngestionRuntimeConfig = IngestionRuntimeConfig(),
    publicPolicy: PublicSourcePolicy = .defaultPolicy,
    dnsResolver: any DNSResolving = SystemDNSResolver(),
    transport: any PinnedEndpointTransporting = NWConnectionPinnedTransport(),
    domExtractor: DeterministicDOMExtractor = DeterministicDOMExtractor(),
    webKitExtractor: OnDemandWebKitExtractor,
    inboxConsumer: InboxConsumerCoordinator? = nil,
    postStore: any EncryptedPostStoring,
    keychain: any KeychainStoring,
    clock: any IngestionClock = SystemIngestionClock(),
    onPostPersisted: (@Sendable (CanonicalPost, String) async -> Void)? = nil
  ) {
    let validator = OutboundURLSecurityValidator(
      dnsResolver: dnsResolver, publicPolicy: publicPolicy)
    self.config = config
    self.publicPolicy = publicPolicy
    self.urlValidator = validator
    self.httpClient = BoundedHTTPClient(
      config: config, urlValidator: validator, transport: transport)
    self.domExtractor = domExtractor
    self.webKitExtractor = webKitExtractor
    self.inboxConsumer = inboxConsumer
    self.postStore = postStore
    self.keychain = keychain
    self.clock = clock
    self.onPostPersisted = onPostPersisted
  }

  public func submitLink(_ url: URL, origin: LinkOrigin) async throws(LinkRejection)
    -> PostCaptureEntry
  {
    let ticket: PinnedEndpointTicket
    do {
      ticket = try await urlValidator.validateAndIssueTicket(for: url)
    } catch {
      throw PostCaptureMapper.mapLinkRejection(error)
    }
    let captureId = UUID().uuidString
    let record = CaptureRecord(
      id: captureId,
      url: url,
      origin: origin,
      sourceDomain: ticket.originalHost,
      title: nil,
      status: .queued
    )
    recordsById[captureId] = record
    recordOrder.append(captureId)
    emitSnapshot()

    await processCapture(id: captureId)
    return recordsById[captureId]?.entry ?? record.entry
  }

  public func currentCaptures() async -> [PostCaptureEntry] {
    recordOrder.compactMap { recordsById[$0]?.entry }
  }

  public nonisolated func captureUpdates() -> AsyncStream<[PostCaptureEntry]> {
    let (stream, continuation) = AsyncStream<[PostCaptureEntry]>.makeStream()
    let id = UUID()
    Task { await self.registerContinuation(id, continuation) }
    continuation.onTermination = { [weak self] _ in
      Task { await self?.removeContinuation(id) }
    }
    return stream
  }

  public func resumeAfterSiteLogin(domain: String) async {
    let normalized = PublicSourcePolicy.normalizeHost(domain)
    let matchingIds = recordOrder.filter { id in
      guard let record = recordsById[id] else { return false }
      return record.sourceDomain == normalized
        && record.status == .awaitingSiteLogin(domain: normalized)
    }
    for captureId in matchingIds.prefix(config.nPrePosts) {
      if isForegroundScreenActive {
        await runWebKitCapture(id: captureId)
      } else {
        updateStatus(id: captureId, status: .awaitingForegroundCapture(domain: normalized))
      }
    }
  }

  public func abandon(captureId: String) async {
    recordsById.removeValue(forKey: captureId)
    recordOrder.removeAll { $0 == captureId }
    emitSnapshot()
  }

  public func setForegroundScreenActive(_ isActive: Bool) async {
    isForegroundScreenActive = isActive
    await webKitExtractor.setForegroundScreenActive(isActive)
    if isActive {
      await resumeForegroundDeferredCaptures()
    }
  }

  public func setBackgroundAudioPlaybackActive(_ isActive: Bool) async {
    isBackgroundAudioPlaybackActive = isActive
    if !isForegroundScreenActive && isActive {
      await runBackgroundNativePrefetch()
    }
  }

  public func handleDidEnterBackground() async {
    isForegroundScreenActive = false
    await webKitExtractor.handleDidEnterBackground()
    if let inboxConsumer {
      await inboxConsumer.handleDidEnterBackground()
    }
  }

  public func updatePrefetchConfig(_ prefetchConfig: CapturePrefetchConfig) async {
    config = PostCaptureMapper.makeUpdatedConfig(base: config, prefetch: prefetchConfig)
  }
}
