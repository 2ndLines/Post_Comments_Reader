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

public protocol DNSResolving: Sendable {
  func resolveIPAddresses(for host: String) async throws -> [String]
}

public actor SystemDNSResolver: DNSResolving {
  public init() {}

  public func resolveIPAddresses(for host: String) async throws -> [String] {
    try Self.resolveSynchronously(host: host)
  }

  private static func resolveSynchronously(host: String) throws -> [String] {
    var hints = addrinfo()
    hints.ai_family = AF_UNSPEC
    hints.ai_socktype = SOCK_STREAM

    var resultPtr: UnsafeMutablePointer<addrinfo>?
    let status = host.withCString { hostCString in
      getaddrinfo(hostCString, nil, &hints, &resultPtr)
    }
    guard status == 0, let head = resultPtr else {
      throw OutboundSecurityError.dnsResolutionFailed(host: host)
    }
    defer { freeaddrinfo(head) }

    var resolved: [String] = []
    var cursor: UnsafeMutablePointer<addrinfo>? = head
    while let node = cursor {
      if let ipAddress = formatAddress(node.pointee.ai_addr, family: node.pointee.ai_family),
        !resolved.contains(ipAddress)
      {
        resolved.append(ipAddress)
      }
      cursor = node.pointee.ai_next
    }
    return resolved
  }

  private static func formatAddress(_ sockaddrPtr: UnsafeMutablePointer<sockaddr>?, family: Int32)
    -> String?
  {
    guard let sockaddrPtr else { return nil }
    if family == AF_INET {
      return sockaddrPtr.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { inPtr in
        var addr = inPtr.pointee.sin_addr
        var buf = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
        guard inet_ntop(AF_INET, &addr, &buf, socklen_t(INET_ADDRSTRLEN)) != nil else {
          return nil
        }
        return buf.withUnsafeBufferPointer { bufferPtr in
          bufferPtr.baseAddress.map { String(cString: $0) }
        }
      }
    }
    if family == AF_INET6 {
      return sockaddrPtr.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { in6Ptr in
        var addr = in6Ptr.pointee.sin6_addr
        var buf = [CChar](repeating: 0, count: Int(INET6_ADDRSTRLEN))
        guard inet_ntop(AF_INET6, &addr, &buf, socklen_t(INET6_ADDRSTRLEN)) != nil else {
          return nil
        }
        return buf.withUnsafeBufferPointer { bufferPtr in
          bufferPtr.baseAddress.map { String(cString: $0) }
        }
      }
    }
    return nil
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
    let port = try validateSchemeAndPort(
      scheme: scheme, host: normalizedHost, explicitPort: components.port)
    return ValidatedURLParts(
      scheme: scheme, rawHost: rawHost, normalizedHost: normalizedHost, port: port)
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
        throw .blockedNonPublicAddress(ipAddress: rawIP, reason: reason)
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
