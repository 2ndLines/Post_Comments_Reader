import CryptoKit
import Foundation
import Security
import SharedKit

public protocol AccessTokenProviding: Sendable {
  func currentAccessToken() async -> String
}

public struct StaticAccessTokenProvider: AccessTokenProviding {
  private let token: String

  public init(token: String = "pcr_signed_bearer_token_v26") {
    self.token = token
  }

  public func currentAccessToken() async -> String {
    token
  }
}

public protocol NonceGenerating: Sendable {
  func nextNonce() -> String
}

public struct RandomNonceGenerator: NonceGenerating {
  public init() {}
  public func nextNonce() -> String {
    var bytes = [UInt8](repeating: 0, count: 16)
    _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
    return bytes.map { String(format: "%02x", $0) }.joined()
  }
}

public protocol TraceIdGenerating: Sendable {
  func nextTraceId() -> String
}

public struct RandomTraceIdGenerator: TraceIdGenerating {
  public init() {}
  public func nextTraceId() -> String {
    let raw = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    return "trc_\(raw.prefix(24))"
  }
}

public protocol HmacSigningKeyProviding: Sendable {
  func currentSigningKeyData() async -> Data
}

public struct StaticHmacSigningKeyProvider: HmacSigningKeyProviding {
  private let keyData: Data

  public init(signingKey: SymmetricKey) {
    self.keyData = signingKey.withUnsafeBytes { Data($0) }
  }

  public func currentSigningKeyData() async -> Data {
    keyData
  }
}

/// Generates replay-protected Bearer + HMAC-SHA256 authentication headers per BFF OpenAPI v2.6.
public struct RequestHmacSigner: Sendable {
  private let signingKeyData: Data
  private let signingKeyProvider: (any HmacSigningKeyProviding)?
  private let accessTokenProvider: any AccessTokenProviding
  private let deviceAttestProvider: any DeviceAttestProviding
  private let nonceGenerator: any NonceGenerating
  private let traceIdGenerator: any TraceIdGenerating

  public init(
    signingKey: SymmetricKey,
    accessTokenProvider: any AccessTokenProviding = StaticAccessTokenProvider(),
    deviceAttestProvider: any DeviceAttestProviding = EphemeralDeviceAttestProvider(),
    nonceGenerator: any NonceGenerating = RandomNonceGenerator(),
    traceIdGenerator: any TraceIdGenerating = RandomTraceIdGenerator()
  ) {
    self.signingKeyData = signingKey.withUnsafeBytes { Data($0) }
    self.signingKeyProvider = nil
    self.accessTokenProvider = accessTokenProvider
    self.deviceAttestProvider = deviceAttestProvider
    self.nonceGenerator = nonceGenerator
    self.traceIdGenerator = traceIdGenerator
  }

  public init(
    signingKeyProvider: any HmacSigningKeyProviding,
    accessTokenProvider: any AccessTokenProviding,
    deviceAttestProvider: any DeviceAttestProviding = EphemeralDeviceAttestProvider(),
    nonceGenerator: any NonceGenerating = RandomNonceGenerator(),
    traceIdGenerator: any TraceIdGenerating = RandomTraceIdGenerator()
  ) {
    self.signingKeyData = Data()
    self.signingKeyProvider = signingKeyProvider
    self.accessTokenProvider = accessTokenProvider
    self.deviceAttestProvider = deviceAttestProvider
    self.nonceGenerator = nonceGenerator
    self.traceIdGenerator = traceIdGenerator
  }

  public func signRequest(
    method: String,
    path: String,
    region: RegionCode,
    nowEpochMs: Int64,
    body: Data,
    attestToken: String = "ios_device_attest_default",
    bearerToken: String = "pcr_signed_bearer_token_v26",
    overrideSigningKeyData: Data? = nil
  ) -> [String: String] {
    let timestampSec = nowEpochMs / 1000
    let nonce = nonceGenerator.nextNonce()
    let traceId = traceIdGenerator.nextTraceId()
    let hmacHex = computePayloadHmacHex(
      canonicalHeaderInput: HmacCanonicalInput(
        method: method,
        path: path,
        region: region,
        timestampSec: timestampSec,
        nonce: nonce
      ),
      body: body,
      keyData: overrideSigningKeyData ?? signingKeyData
    )
    return [
      "Authorization": "Bearer \(bearerToken)",
      "X-Trace-ID": traceId,
      "X-Region-Code": region.rawValue,
      "X-Timestamp": "\(timestampSec)",
      "X-Nonce": nonce,
      "X-Device-Attest": attestToken,
      "X-Payload-HMAC": hmacHex,
    ]
  }

  public func signRequestAsync(
    method: String,
    path: String,
    region: RegionCode,
    nowEpochMs: Int64,
    body: Data
  ) async -> [String: String] {
    let attest = await deviceAttestProvider.currentAttestationToken()
    let bearer = await accessTokenProvider.currentAccessToken()
    let dynamicKey = await signingKeyProvider?.currentSigningKeyData()
    return signRequest(
      method: method,
      path: path,
      region: region,
      nowEpochMs: nowEpochMs,
      body: body,
      attestToken: attest,
      bearerToken: bearer,
      overrideSigningKeyData: dynamicKey
    )
  }

  public func verifyHeaders(
    _ headers: [String: String],
    method: String,
    path: String,
    region: RegionCode,
    body: Data
  ) -> Bool {
    guard let headerRegion = headers["X-Region-Code"], headerRegion == region.rawValue,
      let tsRaw = headers["X-Timestamp"], let tsSec = Int64(tsRaw),
      let nonce = headers["X-Nonce"], nonce.count >= 16,
      let providedHmac = headers["X-Payload-HMAC"]
    else {
      return false
    }
    let expected = computePayloadHmacHex(
      canonicalHeaderInput: HmacCanonicalInput(
        method: method,
        path: path,
        region: region,
        timestampSec: tsSec,
        nonce: nonce
      ),
      body: body,
      keyData: signingKeyData
    )
    return expected == providedHmac.lowercased()
  }

  private struct HmacCanonicalInput {
    let method: String
    let path: String
    let region: RegionCode
    let timestampSec: Int64
    let nonce: String
  }

  private func computePayloadHmacHex(
    canonicalHeaderInput: HmacCanonicalInput,
    body: Data,
    keyData: Data
  ) -> String {
    let prefix =
      "\(canonicalHeaderInput.method.uppercased())\n\(canonicalHeaderInput.path)\n\(canonicalHeaderInput.region.rawValue)\n\(canonicalHeaderInput.timestampSec)\n\(canonicalHeaderInput.nonce)\n"
    var canonicalBytes = Data(prefix.utf8)
    canonicalBytes.append(body)
    let key = SymmetricKey(data: keyData)
    let mac = HMAC<SHA256>.authenticationCode(for: canonicalBytes, using: key)
    return mac.map { String(format: "%02x", $0) }.joined()
  }
}
