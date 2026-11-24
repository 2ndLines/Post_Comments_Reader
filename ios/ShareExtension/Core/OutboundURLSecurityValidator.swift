import Darwin
import Foundation

public enum OutboundSecurityError: Error, Sendable, Equatable {
  case invalidURL
  case disallowedScheme(String)
  case disallowedPort(Int)
  case userInfoNotAllowed
  case emptyOrInvalidHost
  case dnsResolutionFailed(host: String)
  case blockedNonPublicAddress(ipAddress: String, reason: String)
  case redirectLimitExceeded(maxRedirects: Int)
  case responseSizeLimitExceeded(maxBytes: Int)
  case requestTimedOut(timeoutMs: Int)
  case transportFailure(reason: String)
}

/// Immutable endpoint ticket binding a single pre-validated public IP while retaining originalHost for TLS SNI.
public struct PinnedEndpointTicket: Sendable, Equatable {
  public let originalURL: URL
  public let scheme: String
  public let originalHost: String
  public let port: UInt16
  public let pinnedIPAddress: String
  public let allValidatedIPs: [String]

  public init(
    originalURL: URL,
    scheme: String,
    originalHost: String,
    port: UInt16,
    pinnedIPAddress: String,
    allValidatedIPs: [String]
  ) {
    self.originalURL = originalURL
    self.scheme = scheme
    self.originalHost = originalHost
    self.port = port
    self.pinnedIPAddress = pinnedIPAddress
    self.allValidatedIPs = allValidatedIPs
  }
}

public actor OutboundURLSecurityValidator {
  private let dnsResolver: any DNSResolving
  private let publicPolicy: PublicSourcePolicy

  public init(
    dnsResolver: any DNSResolving = SystemDNSResolver(),
    publicPolicy: PublicSourcePolicy = .defaultPolicy
  ) {
    self.dnsResolver = dnsResolver
    self.publicPolicy = publicPolicy
  }

  public func validateAndIssueTicket(for url: URL) async throws(OutboundSecurityError)
    -> PinnedEndpointTicket
  {
    let parts = try parseAndValidateURLComponents(url)

    if let literalResult = IPAddressClassifier.classifyLiteralHostIfApplicable(parts.rawHost) {
      return try ticketForLiteralHost(
        url: url,
        parts: parts,
        literalResult: literalResult
      )
    }

    let rawIPs = try await resolveHostSafely(host: parts.normalizedHost)
    let validatedIPs = try validateAllResolvedIPs(rawIPs, host: parts.normalizedHost)

    guard let primaryIP = validatedIPs.first else {
      throw .dnsResolutionFailed(host: parts.normalizedHost)
    }

    return PinnedEndpointTicket(
      originalURL: url,
      scheme: parts.scheme,
      originalHost: parts.normalizedHost,
      port: parts.port,
      pinnedIPAddress: primaryIP,
      allValidatedIPs: validatedIPs
    )
  }

  private struct ValidatedURLParts {
    let scheme: String
    let rawHost: String
    let normalizedHost: String
    let port: UInt16
  }

  private func parseAndValidateURLComponents(_ url: URL) throws(OutboundSecurityError)
    -> ValidatedURLParts
  {
    guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
      throw .invalidURL
    }
    if components.user != nil || components.password != nil {
      throw .userInfoNotAllowed
    }
    guard let rawHost = components.host, !rawHost.isEmpty else {
      throw .emptyOrInvalidHost
    }
    let normalizedHost = PublicSourcePolicy.normalizeHost(rawHost)
    guard !normalizedHost.isEmpty else {
      throw .emptyOrInvalidHost
    }
    let scheme = (components.scheme ?? "").lowercased()
    if scheme == "http" || scheme == "https",
      let literal = IPAddressClassifier.classifyLiteralHostIfApplicable(rawHost),
      case .blocked(let reason) = literal
    {
      throw .blockedNonPublicAddress(ipAddress: rawHost, reason: reason)
    }
    if scheme == "http" || scheme == "https", Self.isLocalOrPrivateHostname(normalizedHost) {
      throw .blockedNonPublicAddress(ipAddress: normalizedHost, reason: "local_hostname_forbidden")
    }
    let port = try validateSchemeAndPort(
      scheme: scheme, host: normalizedHost, explicitPort: components.port)
    return ValidatedURLParts(
      scheme: scheme, rawHost: rawHost, normalizedHost: normalizedHost, port: port)
  }

  private static func isLocalOrPrivateHostname(_ host: String) -> Bool {
    if host == "localhost" || !host.contains(".") { return true }
    let localSuffixes = [".localhost", ".local", ".internal", ".home.arpa", ".lan"]
    return localSuffixes.contains { host.hasSuffix($0) }
  }

  private func ticketForLiteralHost(
    url: URL,
    parts: ValidatedURLParts,
    literalResult: IPAddressValidationResult
  ) throws(OutboundSecurityError) -> PinnedEndpointTicket {
    switch literalResult {
    case .blocked(let reason):
      throw .blockedNonPublicAddress(ipAddress: parts.rawHost, reason: reason)
    case .publicRoutable(let normalizedIP):
      return PinnedEndpointTicket(
        originalURL: url,
        scheme: parts.scheme,
        originalHost: IPAddressClassifier.stripBrackets(from: parts.normalizedHost),
        port: parts.port,
        pinnedIPAddress: normalizedIP,
        allValidatedIPs: [normalizedIP]
      )
    }
  }

  private func resolveHostSafely(host: String) async throws(OutboundSecurityError) -> [String] {
    let rawIPs: [String]
    do {
      rawIPs = try await dnsResolver.resolveIPAddresses(for: host)
    } catch let secErr as OutboundSecurityError {
      throw secErr
    } catch {
      throw .dnsResolutionFailed(host: host)
    }
    guard !rawIPs.isEmpty else {
      throw .dnsResolutionFailed(host: host)
    }
    return rawIPs
  }

  private func validateAllResolvedIPs(_ rawIPs: [String], host: String)
    throws(OutboundSecurityError) -> [String]
  {
    var validatedIPs: [String] = []
    for rawIP in rawIPs {
      switch IPAddressClassifier.classify(ipString: rawIP) {
      case .blocked(let reason):
        // System TUN Fake-IP proxies map public domains into RFC 2544 (198.18.0.0/15).
        // Literal 198.18.x.x URLs and local hostnames are already rejected above.
        if reason == "benchmark_198_18_15", !Self.isLocalOrPrivateHostname(host) {
          validatedIPs.append(rawIP)
        } else {
          throw .blockedNonPublicAddress(ipAddress: rawIP, reason: reason)
        }
      case .publicRoutable(let normalizedIP):
        validatedIPs.append(normalizedIP)
      }
    }
    guard !validatedIPs.isEmpty else {
      throw .dnsResolutionFailed(host: host)
    }
    return validatedIPs
  }

  private func validateSchemeAndPort(
    scheme: String,
    host: String,
    explicitPort: Int?
  ) throws(OutboundSecurityError) -> UInt16 {
    let defaultPort: UInt16
    if scheme == "https" {
      defaultPort = 443
    } else if scheme == "http" && publicPolicy.isExplicitHttpAllowed(host) {
      defaultPort = 80
    } else {
      throw .disallowedScheme(scheme)
    }

    if let explicitPort, explicitPort != Int(defaultPort) {
      throw .disallowedPort(explicitPort)
    }
    return defaultPort
  }
}
