import Foundation
import SharedKit

public protocol InboxPublicKeyProviding: Sendable {
  func loadRecipientPublicKey() throws(StorageSecurityError) -> Data
}

/// Reads the Main-App-exported App Groups public key file without touching Keychain or SQLite.
public struct FileInboxPublicKeyProvider: InboxPublicKeyProviding {
  private let publicKeyURL: URL

  public init(publicKeyURL: URL) {
    self.publicKeyURL = publicKeyURL
  }

  public func loadRecipientPublicKey() throws(StorageSecurityError) -> Data {
    guard FileManager.default.fileExists(atPath: publicKeyURL.path) else {
      throw .encryptionKeyUnavailable
    }
    do {
      let data = try Data(contentsOf: publicKeyURL)
      guard data.count == 32 else {
        throw StorageSecurityError.envelopeTamperedOrInvalid
      }
      return data
    } catch let secErr as StorageSecurityError {
      throw secErr
    } catch {
      throw .ioFailure(reason: error.localizedDescription)
    }
  }
}

public enum DeferredGrabReason: String, Sendable, Equatable {
  case loginRequiredOrDynamicSource
  case publicGrabTimedOut
  case publicGrabRequiresWebFallback
}

public enum ShareGrabOutcome: Sendable, Equatable {
  case deliveredPublicPost(envelopeURL: URL, postId: String, unitCount: Int)
  case deliveredDeferredLoginURL(
    envelopeURL: URL, sourceDomain: String, reason: DeferredGrabReason)
}

/// Stateless zero-credential ShareExtension grabber & one-way public-key envelope producer.
/// Strictly avoids SQLite, Keychain, WebKit, and Vision to stay <= 15 MB RAM and prevent 0xdead10cc.
public struct ShareExtensionGrabCoordinator: Sendable {
  private let config: IngestionRuntimeConfig
  private let publicPolicy: PublicSourcePolicy
  private let urlValidator: OutboundURLSecurityValidator
  private let httpClient: BoundedHTTPClient
  private let domExtractor: DeterministicDOMExtractor
  private let publicKeyProvider: any InboxPublicKeyProviding
  private let inboxDirectory: URL
  private let clock: any IngestionClock

  public init(
    config: IngestionRuntimeConfig = IngestionRuntimeConfig(),
    publicPolicy: PublicSourcePolicy = .defaultPolicy,
    dnsResolver: any DNSResolving = SystemDNSResolver(),
    transport: any PinnedEndpointTransporting = NWConnectionPinnedTransport(),
    domExtractor: DeterministicDOMExtractor = DeterministicDOMExtractor(),
    publicKeyProvider: any InboxPublicKeyProviding,
    inboxDirectory: URL,
    clock: any IngestionClock = SystemIngestionClock()
  ) {
    let validator = OutboundURLSecurityValidator(
      dnsResolver: dnsResolver,
      publicPolicy: publicPolicy
    )
    self.config = config
    self.publicPolicy = publicPolicy
    self.urlValidator = validator
    self.httpClient = BoundedHTTPClient(
      config: config,
      urlValidator: validator,
      transport: transport
    )
    self.domExtractor = domExtractor
    self.publicKeyProvider = publicKeyProvider
    self.inboxDirectory = inboxDirectory
    self.clock = clock
  }

  public func processSharedURL(_ url: URL) async throws -> ShareGrabOutcome {
    let initialTicket = try await urlValidator.validateAndIssueTicket(for: url)
    let domain = initialTicket.originalHost

    if publicPolicy.classify(domain: domain) == .loginRequiredOrDynamic {
      return try sealAndDeliverDeferred(
        url: url, domain: domain, reason: .loginRequiredOrDynamicSource)
    }
    return try await fetchPublicPostOrDowngrade(url: url, domain: domain)
  }

  private func fetchPublicPostOrDowngrade(url: URL, domain: String) async throws
    -> ShareGrabOutcome
  {
    do {
      let response = try await httpClient.fetch(url: url)
      guard (200...299).contains(response.statusCode),
        let html = decodeResponseHTML(response.body)
      else {
        return try sealAndDeliverDeferred(
          url: url, domain: domain, reason: .publicGrabRequiresWebFallback)
      }
      let cacheDomain = publicPolicy.resolveEffectiveCacheDomain(
        for: response.finalTicket.originalHost,
        usedCredentials: false
      )
      let post = domExtractor.extractPost(
        rawHTML: html,
        sourceURL: response.finalTicket.originalURL,
        clientCacheDomain: cacheDomain,
        config: config
      )
      let envelopeURL = try sealAndDeliver(payload: .grabbedPublicPost(post))
      return .deliveredPublicPost(
        envelopeURL: envelopeURL,
        postId: post.postId,
        unitCount: post.units.count
      )
    } catch OutboundSecurityError.requestTimedOut {
      return try sealAndDeliverDeferred(url: url, domain: domain, reason: .publicGrabTimedOut)
    } catch let secErr as OutboundSecurityError {
      throw secErr
    } catch {
      return try sealAndDeliverDeferred(
        url: url, domain: domain, reason: .publicGrabRequiresWebFallback)
    }
  }

  private func decodeResponseHTML(_ body: Data) -> String? {
    String(data: body, encoding: .utf8) ?? String(data: body, encoding: .isoLatin1)
  }

  private func sealAndDeliverDeferred(
    url: URL,
    domain: String,
    reason: DeferredGrabReason
  ) throws -> ShareGrabOutcome {
    let payload = InboxEnvelopePayload.deferredLoginRequiredUrl(
      url: url.absoluteString,
      sourceDomain: domain
    )
    let envelopeURL = try sealAndDeliver(payload: payload)
    return .deliveredDeferredLoginURL(
      envelopeURL: envelopeURL,
      sourceDomain: domain,
      reason: reason
    )
  }

  private func sealAndDeliver(payload: InboxEnvelopePayload) throws -> URL {
    let publicKeyRaw = try publicKeyProvider.loadRecipientPublicKey()
    let sealed = try InboxEnvelopeCrypto.seal(
      payload: payload,
      recipientPublicKeyRaw: publicKeyRaw,
      nowEpochMs: clock.nowEpochMs()
    )
    return try InboxEnvelopeCrypto.atomicDeliverToInbox(
      envelope: sealed,
      inboxDirectory: inboxDirectory
    )
  }
}
