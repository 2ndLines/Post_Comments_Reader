import CryptoKit
import Foundation
import SharedKit

private struct JwsHeaderWire: Decodable, Sendable {
  let alg: String
}

enum ClientConfigBundleVerifier {
  static func makeSnakeCaseDecoder() -> JSONDecoder {
    let decoder = JSONDecoder()
    decoder.keyDecodingStrategy = .convertFromSnakeCase
    return decoder
  }

  static func makeSnakeCaseEncoder() -> JSONEncoder {
    let encoder = JSONEncoder()
    encoder.keyEncodingStrategy = .convertToSnakeCase
    return encoder
  }

  static func verify(bundle: ClientConfigBundleWire, publicKeyBase64: String) -> Bool {
    guard let keyData = Data(base64Encoded: publicKeyBase64),
      let publicKey = try? Curve25519.Signing.PublicKey(rawRepresentation: keyData)
    else { return false }
    let parts = bundle.signedBundleJws.split(separator: ".", omittingEmptySubsequences: false)
    guard parts.count == 3 else { return false }
    let (headerSeg, payloadSeg, sigSeg) = (String(parts[0]), String(parts[1]), String(parts[2]))
    let snakeDecoder = makeSnakeCaseDecoder()
    guard let headerData = decodeBase64Url(headerSeg),
      let header = try? JSONDecoder().decode(JwsHeaderWire.self, from: headerData),
      header.alg == "EdDSA",
      let sigData = decodeBase64Url(sigSeg), sigData.count == 64,
      let signingInput = "\(headerSeg).\(payloadSeg)".data(using: .ascii),
      publicKey.isValidSignature(sigData, for: signingInput),
      let payloadData = decodeBase64Url(payloadSeg),
      let signedPayload = try? snakeDecoder.decode(
        ClientConfigBundlePayload.self, from: payloadData)
    else { return false }
    return signedPayload == bundle.payload
  }

  static func compareSemver(_ lhs: String, _ rhs: String) -> Int? {
    guard let left = parseSemver(lhs), let right = parseSemver(rhs) else { return nil }
    for idx in 0..<3 where left[idx] != right[idx] { return left[idx] < right[idx] ? -1 : 1 }
    return 0
  }

  private static func parseSemver(_ raw: String) -> [Int]? {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    let stripped =
      (trimmed.first == "v" || trimmed.first == "V") ? String(trimmed.dropFirst()) : trimmed
    let core =
      stripped.split(whereSeparator: { $0 == "-" || $0 == "+" }).first.map(String.init) ?? ""
    let segments = core.split(separator: ".", omittingEmptySubsequences: false)
    guard (1...3).contains(segments.count) else { return nil }
    var values = [0, 0, 0]
    for (idx, seg) in segments.enumerated() {
      guard !seg.isEmpty, seg.allSatisfy(\.isNumber), let num = Int(seg), num >= 0 else {
        return nil
      }
      values[idx] = num
    }
    return values
  }

  private static func decodeBase64Url(_ segment: String) -> Data? {
    guard !segment.isEmpty else { return nil }
    var base64 = segment.replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    let remainder = base64.count % 4
    if remainder > 0 { base64 += String(repeating: "=", count: 4 - remainder) }
    return Data(base64Encoded: base64)
  }
}

actor ClientConfigBundleManager: ClientConfigBundleManaging {
  static let minimumRefreshIntervalMs: Int64 = 900_000
  static let defaultTrustedPublicKeyBase64 = "y5IRfy4AzFjIe6oC7gAknWtXMCEjbwGPsbCbZ2ioSDo="

  private let config: BffRuntimeConfig
  private let transport: any StreamingHttpTransport
  private let currentClientVersion: String
  private let trustedPublicKeyBase64: String
  private let nowEpochMs: @Sendable () -> Int64
  private let minimumRefreshIntervalMs: Int64
  private let decoder = ClientConfigBundleVerifier.makeSnakeCaseDecoder()

  private var activeBundle: ClientConfigBundleWire?
  private var isUsingBundledFallback = true
  private var forcedUpgradeMinVersion: String?
  private var lastFetchEpochMs: Int64?
  private var lastRejectionReason: ConfigBundleRejectionReason?
  private var recommendedPromptShownVersions: Set<String>

  init(
    config: BffRuntimeConfig,
    transport: any StreamingHttpTransport,
    currentClientVersion: String,
    trustedPublicKeyBase64: String = ClientConfigBundleManager.defaultTrustedPublicKeyBase64,
    bundledConfigDataProvider: @Sendable () -> Data? =
      ClientConfigBundleManager.loadBundledConfigData,
    nowEpochMs: @escaping @Sendable () -> Int64 = { Int64(Date().timeIntervalSince1970 * 1_000) },
    minimumRefreshIntervalMs: Int64 = ClientConfigBundleManager.minimumRefreshIntervalMs,
    recommendedPromptShownVersions: Set<String> = []
  ) {
    self.config = config
    self.transport = transport
    self.currentClientVersion = currentClientVersion
    self.trustedPublicKeyBase64 = trustedPublicKeyBase64
    self.nowEpochMs = nowEpochMs
    self.minimumRefreshIntervalMs = max(0, minimumRefreshIntervalMs)
    self.recommendedPromptShownVersions = recommendedPromptShownVersions
    let initDecoder = ClientConfigBundleVerifier.makeSnakeCaseDecoder()
    if let data = bundledConfigDataProvider(),
      let decoded = try? initDecoder.decode(ClientConfigBundleWire.self, from: data),
      ClientConfigBundleVerifier.verify(bundle: decoded, publicKeyBase64: trustedPublicKeyBase64)
    {
      self.activeBundle = decoded
      self.isUsingBundledFallback = true
    }
  }

  static func loadBundledConfigData() -> Data? {
    Bundle.main.url(forResource: "bundled_config_bundle", withExtension: "json")
      .flatMap { try? Data(contentsOf: $0) }
  }

  func currentEvaluation() async -> ClientConfigEvaluation { buildEvaluation() }

  func markRecommendedPromptShown(version: String) async {
    recommendedPromptShownVersions.insert(version)
  }

  func refreshIfDue(force: Bool = false) async -> ClientConfigEvaluation {
    let nowMs = nowEpochMs()
    if !force, let lastMs = lastFetchEpochMs, nowMs - lastMs < minimumRefreshIntervalMs {
      return buildEvaluation()
    }
    guard let url = buildBundleURL() else {
      lastRejectionReason = .invalidPayload
      return buildEvaluation()
    }
    let headers = ["Accept": "application/json", "X-Region-Code": config.defaultRegion.rawValue]
    let response: (statusCode: Int, data: Data)
    do {
      response = try await transport.fetchData(url: url, method: "GET", headers: headers, body: nil)
    } catch {
      lastRejectionReason = .transportFailed
      return buildEvaluation()
    }
    lastFetchEpochMs = nowMs
    guard response.statusCode == 200,
      let remote = try? decoder.decode(ClientConfigBundleWire.self, from: response.data)
    else {
      lastRejectionReason = .invalidPayload
      return buildEvaluation()
    }
    applyVerifiedBundle(remote)
    return buildEvaluation()
  }

  private func applyVerifiedBundle(_ candidate: ClientConfigBundleWire) {
    guard
      ClientConfigBundleVerifier.verify(
        bundle: candidate, publicKeyBase64: trustedPublicKeyBase64)
    else {
      lastRejectionReason = .invalidSignature
      return
    }
    guard
      let cmp = ClientConfigBundleVerifier.compareSemver(
        currentClientVersion, candidate.minSupportedVersion)
    else {
      lastRejectionReason = .incompatibleMinVersion
      return
    }
    if cmp < 0 {
      if candidate.upgradePolicy == .force {
        forcedUpgradeMinVersion = candidate.minSupportedVersion
        lastRejectionReason = nil
      } else {
        lastRejectionReason = .incompatibleMinVersion
      }
      return
    }
    forcedUpgradeMinVersion = nil
    activeBundle = candidate
    isUsingBundledFallback = false
    lastRejectionReason = nil
  }

  private func buildBundleURL() -> URL? {
    let base = config.makeRouter(for: config.defaultRegion).baseURL()
      .appendingPathComponent(ConvergedApiRoute.clientConfigBundle.relativePath)
    var components = URLComponents(url: base, resolvingAgainstBaseURL: false)
    components?.queryItems = [
      URLQueryItem(name: "client_version", value: currentClientVersion),
      URLQueryItem(name: "region_code", value: config.defaultRegion.rawValue),
    ]
    return components?.url
  }

  private func buildEvaluation() -> ClientConfigEvaluation {
    let policy: ClientUpgradePolicy =
      forcedUpgradeMinVersion != nil ? .force : (activeBundle?.upgradePolicy ?? .none)
    let minVersion = forcedUpgradeMinVersion ?? activeBundle?.minSupportedVersion ?? "1.0.0"
    let recVersion = activeBundle?.recommendedVersion ?? minVersion
    let showRecommended =
      policy == .recommended && !recommendedPromptShownVersions.contains(recVersion)
    return ClientConfigEvaluation(
      activeBundleVersion: activeBundle?.bundleVersion ?? "unavailable",
      upgradePolicy: policy, minSupportedVersion: minVersion, recommendedVersion: recVersion,
      shouldShowRecommendedPrompt: showRecommended,
      activeRuntimeFlags: activeBundle?.runtimeFlags ?? .defaultFlags,
      isUsingBundledFallback: isUsingBundledFallback, lastRejectionReason: lastRejectionReason)
  }
}
