import Foundation
import SharedKit

private struct RuntimeParamsRootPayload: Decodable {
  let ingestion: RuntimeIngestionSection
  let clientLimits: RuntimeClientLimitsSection

  enum CodingKeys: String, CodingKey {
    case ingestion
    case clientLimits = "client_limits"
  }
}

private struct RuntimeIngestionSection: Decodable {
  let nPrePosts: Int
  let cBatchComments: Int
  let nRedirMax: Int
  let bMaxBytes: Int
  let tauLineage: Double
  let extGrabTimeoutMs: Int

  enum CodingKeys: String, CodingKey {
    case nPrePosts = "n_pre_posts"
    case cBatchComments = "c_batch_comments"
    case nRedirMax = "n_redir_max"
    case bMaxBytes = "b_max_bytes"
    case tauLineage = "tau_lineage"
    case extGrabTimeoutMs = "ext_grab_timeout_ms"
  }
}

private struct RuntimeClientLimitsSection: Decodable {
  let extRamMaxBytes: Int
  let bgRamMaxBytes: Int

  enum CodingKeys: String, CodingKey {
    case extRamMaxBytes = "ext_ram_max_bytes"
    case bgRamMaxBytes = "bg_ram_max_bytes"
  }
}

/// Parameterized ingestion and client limit configuration loaded from runtime_params.default.json.
public struct IngestionRuntimeConfig: Codable, Sendable, Equatable {
  public let nPrePosts: Int
  public let cBatchComments: Int
  public let nRedirMax: Int
  public let bMaxBytes: Int
  public let tauLineage: Double
  public let extGrabTimeoutMs: Int
  public let extRamMaxBytes: Int
  public let bgRamMaxBytes: Int

  public init(
    nPrePosts: Int = 3,
    cBatchComments: Int = 70,
    nRedirMax: Int = 3,
    bMaxBytes: Int = 5_242_880,
    tauLineage: Double = 0.85,
    extGrabTimeoutMs: Int = 2500,
    extRamMaxBytes: Int = 15_728_640,
    bgRamMaxBytes: Int = 83_886_080
  ) {
    self.nPrePosts = max(1, nPrePosts)
    self.cBatchComments = max(1, cBatchComments)
    self.nRedirMax = max(0, nRedirMax)
    self.bMaxBytes = max(1, bMaxBytes)
    self.tauLineage = min(1.0, max(0.0, tauLineage))
    self.extGrabTimeoutMs = max(1, extGrabTimeoutMs)
    self.extRamMaxBytes = max(1, extRamMaxBytes)
    self.bgRamMaxBytes = max(1, bgRamMaxBytes)
  }

  public static func load(fromRuntimeParamsData data: Data) throws -> IngestionRuntimeConfig {
    let decoded = try JSONDecoder().decode(RuntimeParamsRootPayload.self, from: data)
    return IngestionRuntimeConfig(
      nPrePosts: decoded.ingestion.nPrePosts,
      cBatchComments: decoded.ingestion.cBatchComments,
      nRedirMax: decoded.ingestion.nRedirMax,
      bMaxBytes: decoded.ingestion.bMaxBytes,
      tauLineage: decoded.ingestion.tauLineage,
      extGrabTimeoutMs: decoded.ingestion.extGrabTimeoutMs,
      extRamMaxBytes: decoded.clientLimits.extRamMaxBytes,
      bgRamMaxBytes: decoded.clientLimits.bgRamMaxBytes
    )
  }
}

public protocol IngestionClock: Sendable {
  func nowEpochMs() -> Int64
}

public struct SystemIngestionClock: IngestionClock {
  public init() {}

  public func nowEpochMs() -> Int64 {
    Int64(Date().timeIntervalSince1970 * 1000.0)
  }
}

public enum SourceDomainClassification: Sendable, Equatable {
  case publicAllowlisted
  case loginRequiredOrDynamic
}

public struct PublicSourcePolicy: Sendable, Equatable {
  public let allowedPublicDomains: Set<String>
  public let explicitHttpPublicDomains: Set<String>

  public static let defaultPolicy = PublicSourcePolicy(
    allowedPublicDomains: [
      "www.reddit.com",
      "old.reddit.com",
      "reddit.com",
      "news.ycombinator.com",
      "www.v2ex.com",
      "v2ex.com",
      "lobste.rs",
      "discuss.huggingface.co",
    ],
    explicitHttpPublicDomains: []
  )

  public init(
    allowedPublicDomains: Set<String> = PublicSourcePolicy.defaultPolicy.allowedPublicDomains,
    explicitHttpPublicDomains: Set<String> = []
  ) {
    self.allowedPublicDomains = Set(allowedPublicDomains.map(Self.normalizeHost))
    self.explicitHttpPublicDomains = Set(explicitHttpPublicDomains.map(Self.normalizeHost))
  }

  public static func normalizeHost(_ host: String) -> String {
    var normalized = host.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    while normalized.hasSuffix(".") {
      normalized.removeLast()
    }
    return normalized
  }

  public func isPublicAllowlisted(_ domain: String) -> Bool {
    allowedPublicDomains.contains(Self.normalizeHost(domain))
  }

  public func isExplicitHttpAllowed(_ domain: String) -> Bool {
    explicitHttpPublicDomains.contains(Self.normalizeHost(domain))
  }

  public func classify(domain: String) -> SourceDomainClassification {
    isPublicAllowlisted(domain) ? .publicAllowlisted : .loginRequiredOrDynamic
  }

  public func resolveEffectiveCacheDomain(for domain: String, usedCredentials: Bool) -> CacheDomain
  {
    if usedCredentials || !isPublicAllowlisted(domain) {
      return .privateDomain
    }
    return .publicDomain
  }
}
