import Foundation
import SharedKit

/// Runs an on-demand connectivity, BFF `/healthz`, local encrypted storage, and telemetry check.
actor AppConnectivityProber {
  private let config: BffRuntimeConfig
  private let transport: any StreamingHttpTransport
  private let sessionStore: BffSessionStore
  private let networkMonitor: any NetworkStatusMonitoring
  private let storageDirectory: URL
  private let diagnostics: SanitizedDiagnosticsStore
  private let epochMsProvider: @Sendable () -> Int64

  init(
    config: BffRuntimeConfig,
    transport: any StreamingHttpTransport,
    sessionStore: BffSessionStore,
    networkMonitor: any NetworkStatusMonitoring,
    storageDirectory: URL,
    diagnostics: SanitizedDiagnosticsStore,
    epochMsProvider: @escaping @Sendable () -> Int64
  ) {
    self.config = config
    self.transport = transport
    self.sessionStore = sessionStore
    self.networkMonitor = networkMonitor
    self.storageDirectory = storageDirectory
    self.diagnostics = diagnostics
    self.epochMsProvider = epochMsProvider
  }

  func runCheck() async -> ConnectivityCheckSnapshot {
    let checkedAtMs = epochMsProvider()
    let isOnline = await networkMonitor.isConnected()
    let region = await sessionStore.currentRegion()
    let serviceResult = await probeService(region: region, isOnline: isOnline)
    let storageResult = checkLocalStorage()
    return ConnectivityCheckSnapshot(
      checkedAtEpochMs: checkedAtMs,
      networkState: isOnline ? .healthy : .failed,
      networkSummary: isOnline
        ? String(appLocalized: "已连接网络")
        : String(appLocalized: "本机未连接网络"),
      serviceState: serviceResult.state,
      serviceSummary: serviceResult.summary,
      serviceLatencyMs: serviceResult.latencyMs,
      storageState: storageResult.state,
      storageSummary: storageResult.summary,
      activeRegion: region,
      telemetryModeSummary: Self.localizedTelemetrySummary(for: region)
    )
  }

  private struct ServiceProbeResult: Sendable {
    let state: DiagnosticCheckState
    let summary: String
    let latencyMs: Int?
  }

  private func probeService(region: RegionCode, isOnline: Bool) async -> ServiceProbeResult {
    let healthURL = config.makeRouter(for: region).baseURL().appendingPathComponent("healthz")
    let startMs = epochMsProvider()
    do {
      let (statusCode, _) = try await transport.fetchData(
        url: healthURL, method: "GET", headers: ["Accept": "application/json"], body: nil)
      let elapsedMs = max(0, Int(epochMsProvider() - startMs))
      if (200...299).contains(statusCode) {
        return ServiceProbeResult(
          state: .healthy, summary: String(appLocalized: "服务连接正常"), latencyMs: elapsedMs)
      }
      let fault = AppFaultClassifier.classifyHttpStatus(
        statusCode, errorCode: "HEALTHZ_\(statusCode)")
      await diagnostics.record(module: "healthz", fault: fault)
      return ServiceProbeResult(state: .failed, summary: fault.userMessage, latencyMs: elapsedMs)
    } catch {
      let fault = AppFaultClassifier.classify(error: error, isNetworkConnected: isOnline)
      await diagnostics.record(module: "healthz", fault: fault)
      if fault.category == .serviceUnavailable && config.allowsLocalPlaintextHTTP {
        return ServiceProbeResult(
          state: .failed, summary: String(appLocalized: "本地服务未启动或连接被拒"), latencyMs: nil)
      }
      return ServiceProbeResult(state: .failed, summary: fault.userMessage, latencyMs: nil)
    }
  }

  private func checkLocalStorage() -> (state: DiagnosticCheckState, summary: String) {
    let fileManager = FileManager.default
    do {
      try fileManager.createDirectory(at: storageDirectory, withIntermediateDirectories: true)
      let probeURL = storageDirectory.appendingPathComponent(".diag_probe")
      try Data([0x01]).write(to: probeURL, options: .atomic)
      try? fileManager.removeItem(at: probeURL)
      return (.healthy, String(appLocalized: "本机加密存储正常"))
    } catch {
      return (.failed, String(appLocalized: "本机存储读写异常"))
    }
  }

  static func localizedTelemetrySummary(for region: RegionCode) -> String {
    if RegionalTelemetryPolicy.allowsExternalCrashTelemetry(for: region) {
      return String(appLocalized: "MetricKit + Crashlytics（匿名）")
    }
    return String(appLocalized: "仅本机 MetricKit（境内合规）")
  }
}
