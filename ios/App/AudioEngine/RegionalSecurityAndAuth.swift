import CryptoKit
import Foundation
import Security
import SharedKit

/// Immutable account home_region endpoint router (SDD v2.6 Section 2.1).
/// Never dynamically switches across CN-Region and Global-Region on network roaming.
public struct RegionalEndpointRouter: Sendable, Equatable {
  public let homeRegion: RegionCode
  private let baseUrlByRegion: [RegionCode: URL]

  public init(
    homeRegion: RegionCode,
    cnBaseUrl: URL? = nil,
    globalBaseUrl: URL? = nil
  ) {
    self.homeRegion = homeRegion
    let defaultCn = URL(string: "https://cn-edge.reader.internal")
    let defaultGlobal = URL(string: "https://global-edge.reader.internal")
    var map: [RegionCode: URL] = [:]
    if let cnUrl = cnBaseUrl ?? defaultCn {
      map[.cnRegion] = cnUrl
    }
    if let global = globalBaseUrl ?? defaultGlobal {
      map[.globalRegion] = global
    }
    self.baseUrlByRegion = map
  }

  public func baseURL() -> URL {
    if let url = baseUrlByRegion[homeRegion] {
      return url
    }
    return URL(fileURLWithPath: "/")
  }

  public func orchestrateURL(tokenRegion: RegionCode? = nil) throws -> URL {
    if let tokenRegion, tokenRegion != homeRegion {
      throw AudioEngineError.regionBindingMismatch(expected: homeRegion, actual: tokenRegion)
    }
    return baseURL().appendingPathComponent(ConvergedApiRoute.streamsOrchestrate.relativePath)
  }

  public func onboardingSamplesURL() -> URL {
    baseURL().appendingPathComponent(ConvergedApiRoute.onboardingSamples.relativePath)
  }
}

public struct SpkiPinSet: Sendable, Equatable {
  public let primarySha256: String
  public let backupSha256: String

  public init(primarySha256: String, backupSha256: String) {
    self.primarySha256 = primarySha256.lowercased()
    self.backupSha256 = backupSha256.lowercased()
  }
}

public struct RegionalSpkiPinStore: Sendable, Equatable {
  public let pinsByRegion: [RegionCode: SpkiPinSet]

  public init(pinsByRegion: [RegionCode: SpkiPinSet] = Self.defaultProductionPins()) {
    self.pinsByRegion = pinsByRegion
  }

  public static func defaultProductionPins() -> [RegionCode: SpkiPinSet] {
    [
      .cnRegion: SpkiPinSet(
        primarySha256: "b68b44c994a2d5a474f4c8559cc59c0b557b3be697e055e11c5f6f7ec2c20a01",
        backupSha256: "b68b44c994a2d5a474f4c8559cc59c0b557b3be697e055e11c5f6f7ec2c20a02"
      ),
      .globalRegion: SpkiPinSet(
        primarySha256: "d17f284b5f9e8c3386b9954c2bc84abcf1a539cb90386db5d9ee2605f4830b01",
        backupSha256: "d17f284b5f9e8c3386b9954c2bc84abcf1a539cb90386db5d9ee2605f4830b02"
      ),
    ]
  }
}

public enum MatchedPinType: Sendable, Equatable {
  case primary
  case backup
}

public enum SpkiPinningResult: Sendable, Equatable {
  case trusted(matchedPinType: MatchedPinType)
  case rejected(reason: String)
}

/// Evaluates TLS server trust and SPKI SHA-256 primary/backup certificate pinning.
public struct SpkiPinningEvaluator: Sendable {
  public let pinStore: RegionalSpkiPinStore

  public init(pinStore: RegionalSpkiPinStore = RegionalSpkiPinStore()) {
    self.pinStore = pinStore
  }

  public func evaluateChain(spkiSha256Hashes: [String], region: RegionCode) -> SpkiPinningResult {
    guard let pinSet = pinStore.pinsByRegion[region] else {
      return .rejected(reason: "MISSING_REGION_SPKI_PIN_SET")
    }
    let normalized = spkiSha256Hashes.map { $0.lowercased() }
    if normalized.contains(pinSet.primarySha256) {
      return .trusted(matchedPinType: .primary)
    }
    if normalized.contains(pinSet.backupSha256) {
      return .trusted(matchedPinType: .backup)
    }
    return .rejected(reason: "SPKI_PIN_MISMATCH")
  }

  public func evaluate(serverTrust: SecTrust, host: String, region: RegionCode) -> SpkiPinningResult
  {
    let policy = SecPolicyCreateSSL(true, host as CFString)
    SecTrustSetPolicies(serverTrust, policy)
    var trustError: CFError?
    guard SecTrustEvaluateWithError(serverTrust, &trustError) else {
      return .rejected(reason: "TLS_TRUST_EVALUATION_FAILED")
    }
    guard let chain = SecTrustCopyCertificateChain(serverTrust) as? [SecCertificate] else {
      return .rejected(reason: "EMPTY_CERTIFICATE_CHAIN")
    }
    let hashes = chain.compactMap { Self.spkiSha256Hex(for: $0) }
    return evaluateChain(spkiSha256Hashes: hashes, region: region)
  }

  private static func spkiSha256Hex(for certificate: SecCertificate) -> String? {
    guard let key = SecCertificateCopyKey(certificate),
      let rawKeyData = SecKeyCopyExternalRepresentation(key, nil) as Data?,
      let attrs = SecKeyCopyAttributes(key) as? [CFString: Any],
      let keyType = attrs[kSecAttrKeyType] as? String,
      let header = spkiAsn1Header(
        keyType: keyType, keySizeBits: attrs[kSecAttrKeySizeInBits] as? Int)
    else {
      return nil
    }
    var spki = Data(header)
    spki.append(rawKeyData)
    return SHA256.hash(data: spki).map { String(format: "%02x", $0) }.joined()
  }

  private static func spkiAsn1Header(keyType: String, keySizeBits: Int?) -> [UInt8]? {
    if keyType == (kSecAttrKeyTypeECSECPrimeRandom as String) {
      if keySizeBits == 384 {
        return [
          0x30, 0x76, 0x30, 0x10, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01, 0x06, 0x05,
          0x2B, 0x81, 0x04, 0x00, 0x22, 0x03, 0x62, 0x00,
        ]
      }
      return [
        0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x02, 0x01, 0x06, 0x08,
        0x2A, 0x86, 0x48, 0xCE, 0x3D, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
      ]
    }
    if keyType == (kSecAttrKeyTypeRSA as String) {
      return [
        0x30, 0x82, 0x01, 0x22, 0x30, 0x0D, 0x06, 0x09, 0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01,
        0x01, 0x01, 0x05, 0x00, 0x03, 0x82, 0x01, 0x0F, 0x00,
      ]
    }
    return nil
  }
}
