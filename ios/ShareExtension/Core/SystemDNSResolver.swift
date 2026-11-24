import Darwin
import Foundation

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
