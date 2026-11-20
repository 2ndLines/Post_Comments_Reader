import Darwin
import Foundation

public enum IPAddressValidationResult: Sendable, Equatable {
  case publicRoutable(normalizedIP: String)
  case blocked(reason: String)
}

public enum IPAddressClassifier {
  private struct IPv4BlockedRange {
    let network: UInt32
    let mask: UInt32
    let reason: String
  }

  private static let ipv4BlockedRanges: [IPv4BlockedRange] = [
    IPv4BlockedRange(network: 0x0000_0000, mask: 0xFF00_0000, reason: "unspecified_0_8"),
    IPv4BlockedRange(network: 0x0A00_0000, mask: 0xFF00_0000, reason: "rfc1918_10_8"),
    IPv4BlockedRange(network: 0x6440_0000, mask: 0xFFC0_0000, reason: "cgnat_100_64_10"),
    IPv4BlockedRange(network: 0x7F00_0000, mask: 0xFF00_0000, reason: "loopback_127_8"),
    IPv4BlockedRange(network: 0xA9FE_0000, mask: 0xFFFF_0000, reason: "link_local_metadata"),
    IPv4BlockedRange(network: 0xAC10_0000, mask: 0xFFF0_0000, reason: "rfc1918_172_16_12"),
    IPv4BlockedRange(network: 0xC000_0000, mask: 0xFFFF_FF00, reason: "ietf_protocol_192_0_0"),
    IPv4BlockedRange(network: 0xC0A8_0000, mask: 0xFFFF_0000, reason: "rfc1918_192_168_16"),
    IPv4BlockedRange(network: 0xC612_0000, mask: 0xFFFE_0000, reason: "benchmark_198_18_15"),
    IPv4BlockedRange(network: 0xE000_0000, mask: 0xF000_0000, reason: "multicast_224_4"),
    IPv4BlockedRange(network: 0xF000_0000, mask: 0xF000_0000, reason: "reserved_240_4"),
  ]

  public static func stripBrackets(from host: String) -> String {
    if host.hasPrefix("[") && host.hasSuffix("]") && host.count >= 2 {
      return String(host.dropFirst().dropLast())
    }
    return host
  }

  /// Checks whether a host string is an IPv4/IPv6 literal (including obfuscated integer/octal/hex IPv4).
  public static func classifyLiteralHostIfApplicable(_ host: String) -> IPAddressValidationResult? {
    let stripped = stripBrackets(from: host)
    if stripped.contains(":") || stripped.contains("%") {
      return classify(ipString: stripped)
    }

    var legacyAddr = in_addr()
    if stripped.withCString({ inet_aton($0, &legacyAddr) }) == 1 {
      guard isCanonicalDecimalIPv4(stripped) else {
        return .blocked(reason: "obfuscated_ipv4_literal")
      }
      if case .blocked(let reason) = classifyIPv4Address(legacyAddr) {
        return .blocked(reason: reason)
      }
      var strictAddr = in_addr()
      guard stripped.withCString({ inet_pton(AF_INET, $0, &strictAddr) }) == 1 else {
        return .blocked(reason: "obfuscated_ipv4_literal")
      }
      return classifyIPv4Address(strictAddr)
    }
    return nil
  }

  private static func isCanonicalDecimalIPv4(_ host: String) -> Bool {
    let parts = host.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 4 else { return false }
    for part in parts {
      guard !part.isEmpty, part.allSatisfy(\.isASCII), part.allSatisfy(\.isNumber) else {
        return false
      }
      if part.count > 1 && part.hasPrefix("0") {
        return false
      }
      guard let octet = Int(part), (0...255).contains(octet) else {
        return false
      }
    }
    return true
  }

  public static func classify(ipString: String) -> IPAddressValidationResult {
    let cleaned = stripBrackets(from: ipString.trimmingCharacters(in: .whitespacesAndNewlines))
    if cleaned.isEmpty {
      return .blocked(reason: "empty_ip")
    }
    if cleaned.contains("%") {
      return .blocked(reason: "ipv6_zone_id_forbidden")
    }

    var addr4 = in_addr()
    if cleaned.withCString({ inet_pton(AF_INET, $0, &addr4) }) == 1 {
      return classifyIPv4Address(addr4)
    }

    var addr6 = in6_addr()
    if cleaned.withCString({ inet_pton(AF_INET6, $0, &addr6) }) == 1 {
      return classifyIPv6Address(addr6)
    }

    return .blocked(reason: "unparseable_ip_address")
  }

  private static func classifyIPv4Address(_ addr: in_addr) -> IPAddressValidationResult {
    let value = UInt32(bigEndian: addr.s_addr)
    return classifyIPv4Value(value)
  }

  private static func classifyIPv4Value(_ value: UInt32) -> IPAddressValidationResult {
    for range in ipv4BlockedRanges where (value & range.mask) == range.network {
      return .blocked(reason: range.reason)
    }
    var netOrder = in_addr(s_addr: value.bigEndian)
    var buffer = [CChar](repeating: 0, count: Int(INET_ADDRSTRLEN))
    guard inet_ntop(AF_INET, &netOrder, &buffer, socklen_t(INET_ADDRSTRLEN)) != nil else {
      return .blocked(reason: "ipv4_format_failed")
    }
    let normalized = buffer.withUnsafeBufferPointer { ptr -> String in
      guard let base = ptr.baseAddress else { return "" }
      return String(cString: base)
    }
    return .publicRoutable(normalizedIP: normalized)
  }

  private static func classifyIPv6Address(_ addr: in6_addr) -> IPAddressValidationResult {
    var copy = addr
    let bytes = withUnsafeBytes(of: &copy) { Array($0) }
    guard bytes.count == 16 else {
      return .blocked(reason: "invalid_ipv6_bytes")
    }

    if let embeddedReason = checkEmbeddedIPv4TransitionReason(bytes) {
      return .blocked(reason: embeddedReason)
    }
    if let prefixReason = checkIPv6SpecialPrefixReason(bytes) {
      return .blocked(reason: prefixReason)
    }

    var netOrder = addr
    var buffer = [CChar](repeating: 0, count: Int(INET6_ADDRSTRLEN))
    guard inet_ntop(AF_INET6, &netOrder, &buffer, socklen_t(INET6_ADDRSTRLEN)) != nil else {
      return .blocked(reason: "ipv6_format_failed")
    }
    let normalized = buffer.withUnsafeBufferPointer { ptr -> String in
      guard let base = ptr.baseAddress else { return "" }
      return String(cString: base)
    }
    return .publicRoutable(normalizedIP: normalized)
  }

  private static func checkIPv6SpecialPrefixReason(_ bytes: [UInt8]) -> String? {
    if bytes.allSatisfy({ $0 == 0 }) {
      return "ipv6_unspecified"
    }
    if bytes[0..<15].allSatisfy({ $0 == 0 }) && bytes[15] == 1 {
      return "ipv6_loopback"
    }
    if (bytes[0] & 0xFE) == 0xFC {
      return "ipv6_ula_fc00_7"
    }
    if bytes[0] == 0xFE && (bytes[1] & 0xC0) == 0x80 {
      return "ipv6_link_local_fe80_10"
    }
    if bytes[0] == 0xFE && (bytes[1] & 0xC0) == 0xC0 {
      return "ipv6_site_local_fec0_10"
    }
    if bytes[0] == 0xFF {
      return "ipv6_multicast_ff00_8"
    }
    if bytes[0] == 0x20 && bytes[1] == 0x01 && bytes[2] == 0x00 && bytes[3] == 0x00 {
      return "ipv6_teredo_2001_32"
    }
    return nil
  }

  private static func checkEmbeddedIPv4TransitionReason(_ bytes: [UInt8]) -> String? {
    let isZeroPrefix10 = bytes[0..<10].allSatisfy { $0 == 0 }
    if isZeroPrefix10 && bytes[10] == 0xFF && bytes[11] == 0xFF {
      let ipv4 = ipv4UInt32(bytes, startIndex: 12)
      if case .blocked(let reason) = classifyIPv4Value(ipv4) {
        return "ipv4_mapped_\(reason)"
      }
      return nil
    }
    if isZeroPrefix10 && bytes[10] == 0 && bytes[11] == 0
      && !(bytes[12..<16].allSatisfy { $0 == 0 })
    {
      if bytes[12] == 0 && bytes[13] == 0 && bytes[14] == 0 && bytes[15] == 1 {
        return "ipv6_loopback"
      }
      let ipv4 = ipv4UInt32(bytes, startIndex: 12)
      if case .blocked(let reason) = classifyIPv4Value(ipv4) {
        return "ipv4_compatible_\(reason)"
      }
      return nil
    }
    let isNat64 =
      bytes[0] == 0x00 && bytes[1] == 0x64 && bytes[2] == 0xFF && bytes[3] == 0x9B
      && (bytes[4..<12].allSatisfy { $0 == 0 }
        || (bytes[4] == 0 && bytes[5] == 1 && bytes[6..<12].allSatisfy { $0 == 0 }))
    if isNat64 {
      let ipv4 = ipv4UInt32(bytes, startIndex: 12)
      if case .blocked(let reason) = classifyIPv4Value(ipv4) {
        return "nat64_\(reason)"
      }
    }
    if bytes[0] == 0x20 && bytes[1] == 0x02 {
      let ipv4 = ipv4UInt32(bytes, startIndex: 2)
      if case .blocked(let reason) = classifyIPv4Value(ipv4) {
        return "6to4_\(reason)"
      }
    }
    return nil
  }

  private static func ipv4UInt32(_ bytes: [UInt8], startIndex: Int) -> UInt32 {
    (UInt32(bytes[startIndex]) << 24)
      | (UInt32(bytes[startIndex + 1]) << 16)
      | (UInt32(bytes[startIndex + 2]) << 8)
      | UInt32(bytes[startIndex + 3])
  }
}
