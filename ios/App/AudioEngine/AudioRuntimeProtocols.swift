import Foundation
import Network
import SharedKit

public enum EarconCue: String, Codable, Sendable, Equatable {
  case tuningWait = "TUNING_WAIT"
  case topicSwitch = "TOPIC_SWITCH"
  case bookmarkConfirm = "BOOKMARK_CONFIRM"
  case fallbackAlert = "FALLBACK_ALERT"
}

public enum AudioEngineError: Error, Sendable, Equatable {
  case regionBindingMismatch(expected: RegionCode, actual: RegionCode)
  case spkiPinningFailed(reason: String)
  case integrityViolation(postId: String, unitId: String)
  case postNotFoundLocally(postId: String)
  case networkDisconnected
  case streamInterrupted
  case audioDownloadFailed(reason: String)
  case invalidAudioPayload
  case httpError(statusCode: Int, errorCode: String, message: String, traceId: String)
  case quotaExhaustedUpgradeRequired
  case tierUpgradeRequired
  case dailyFupExceeded
  case offlineTranslationPackUnavailable(sourceLang: String, targetLang: String)
  case invalidServerResponse(reason: String)
}

public struct AudioEngineMetricsSnapshot: Sendable, Equatable {
  public let clientSha256VerifyFailTotal: Int
  public let lastFailoverSwitchDurationMs: Double
  public let bufferedAudioMs: Int
  public let billedStandardDurationMs: Int
  public let remainingQuotaMs: Int
  public let remainingMc: Int
  public let skippedPostIds: [String]
  public let aiGeneratedDisclosure: Bool
  public let deepSynthesisWatermark: Bool

  public init(
    clientSha256VerifyFailTotal: Int = 0,
    lastFailoverSwitchDurationMs: Double = 0,
    bufferedAudioMs: Int = 0,
    billedStandardDurationMs: Int = 0,
    remainingQuotaMs: Int = 0,
    remainingMc: Int = 0,
    skippedPostIds: [String] = [],
    aiGeneratedDisclosure: Bool = false,
    deepSynthesisWatermark: Bool = false
  ) {
    self.clientSha256VerifyFailTotal = clientSha256VerifyFailTotal
    self.lastFailoverSwitchDurationMs = lastFailoverSwitchDurationMs
    self.bufferedAudioMs = bufferedAudioMs
    self.billedStandardDurationMs = billedStandardDurationMs
    self.remainingQuotaMs = remainingQuotaMs
    self.remainingMc = remainingMc
    self.skippedPostIds = skippedPostIds
    self.aiGeneratedDisclosure = aiGeneratedDisclosure
    self.deepSynthesisWatermark = deepSynthesisWatermark
  }
}

public protocol AudioClock: Sendable {
  func nowEpochMs() async -> Int64
  func sleepMs(_ durationMs: Int) async throws
}

public struct SystemAudioClock: AudioClock {
  public init() {}

  public func nowEpochMs() async -> Int64 {
    Int64(Date().timeIntervalSince1970 * 1000.0)
  }

  public func sleepMs(_ durationMs: Int) async throws {
    if durationMs > 0 {
      try await Task.sleep(nanoseconds: UInt64(durationMs) * 1_000_000)
    }
  }
}

public protocol NetworkStatusMonitoring: Sendable {
  func isConnected() async -> Bool
}

public actor SystemNetworkStatusMonitor: NetworkStatusMonitoring {
  private var currentConnected: Bool
  private var monitor: NWPathMonitor?

  public init(initialConnected: Bool = true) {
    self.currentConnected = initialConnected
  }

  public func startMonitoring() {
    guard monitor == nil else { return }
    let pathMonitor = NWPathMonitor()
    pathMonitor.pathUpdateHandler = { [weak self] path in
      let satisfied = path.status == .satisfied
      Task {
        await self?.setConnected(satisfied)
      }
    }
    pathMonitor.start(queue: DispatchQueue(label: "com.pcr.audio.nwpath"))
    monitor = pathMonitor
  }

  public func isConnected() -> Bool {
    currentConnected
  }

  private func setConnected(_ connected: Bool) {
    currentConnected = connected
  }
}

public protocol DeviceAttestProviding: Sendable {
  func currentAttestationToken() async -> String
}

public struct EphemeralDeviceAttestProvider: DeviceAttestProviding {
  private let tokenPrefix: String

  public init(tokenPrefix: String = "ios_attest") {
    self.tokenPrefix = tokenPrefix
  }

  public func currentAttestationToken() async -> String {
    "\(tokenPrefix)_\(UUID().uuidString.replacingOccurrences(of: "-", with: "").prefix(12))"
  }
}
