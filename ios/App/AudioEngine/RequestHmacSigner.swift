import CryptoKit
import Foundation
import Security
import SharedKit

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

/// Generates replay-protected HMAC-SHA256 authentication headers per BFF OpenAPI v2.6.
public struct RequestHmacSigner: Sendable {
  private let signingKeyData: Data
  private let deviceAttestProvider: any DeviceAttestProviding
  private let nonceGenerator: any NonceGenerating
  private let traceIdGenerator: any TraceIdGenerating

  public init(
    signingKey: SymmetricKey,
    deviceAttestProvider: any DeviceAttestProviding = EphemeralDeviceAttestProvider(),
    nonceGenerator: any NonceGenerating = RandomNonceGenerator(),
    traceIdGenerator: any TraceIdGenerating = RandomTraceIdGenerator()
  ) {
    self.signingKeyData = signingKey.withUnsafeBytes { Data($0) }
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
    attestToken: String = "ios_device_attest_default"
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
      body: body
    )
    return [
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
    return signRequest(
      method: method,
      path: path,
      region: region,
      nowEpochMs: nowEpochMs,
      body: body,
      attestToken: attest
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
      body: body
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

  private func computePayloadHmacHex(canonicalHeaderInput: HmacCanonicalInput, body: Data) -> String
  {
    let bodySha = SHA256.hash(data: body).map { String(format: "%02x", $0) }.joined()
    let canonical =
      "\(canonicalHeaderInput.method.uppercased())\n\(canonicalHeaderInput.path)\n\(canonicalHeaderInput.region.rawValue)\n\(canonicalHeaderInput.timestampSec)\n\(canonicalHeaderInput.nonce)\n\(bodySha)"
    let key = SymmetricKey(data: signingKeyData)
    let mac = HMAC<SHA256>.authenticationCode(for: Data(canonical.utf8), using: key)
    return mac.map { String(format: "%02x", $0) }.joined()
  }
}
