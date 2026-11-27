import Foundation
import MetricKit
import SharedKit

/// Abstraction for optional region-gated crash telemetry providers (e.g. Firebase Crashlytics).
protocol CrashTelemetryReporting: Sendable {
  func applyRegionPolicy(region: RegionCode) async
  func isExternalCrashCollectionEnabled() async -> Bool
  func recordNonFatal(event: SanitizedDiagnosticEvent) async
}

/// Region-gated telemetry adapter: enables Crashlytics collection only for `Global-Region` and
/// disables external telemetry collection for `CN-Region`.
actor RegionalCrashTelemetryAdapter: CrashTelemetryReporting {
  private var collectionEnabled: Bool

  init(initialRegion: RegionCode) {
    self.collectionEnabled = RegionalTelemetryPolicy.allowsExternalCrashTelemetry(
      for: initialRegion)
  }

  func applyRegionPolicy(region: RegionCode) async {
    collectionEnabled = RegionalTelemetryPolicy.allowsExternalCrashTelemetry(for: region)
    await ExternalCrashTelemetryRuntime.applyCollectionEnabled(collectionEnabled, region: region)
  }

  func isExternalCrashCollectionEnabled() -> Bool {
    collectionEnabled
  }

  func recordNonFatal(event: SanitizedDiagnosticEvent) async {
    guard collectionEnabled else { return }
    await ExternalCrashTelemetryRuntime.recordSanitizedNonFatal(event)
  }
}

/// Passive Apple MetricKit subscriber capturing OS-level crash, hang, CPU, and disk diagnostics
/// into the local sanitized ring buffer across all regions without uploading PII.
@MainActor
final class MetricKitDiagnosticsBridge: NSObject, MXMetricManagerSubscriber {
  private let store: SanitizedDiagnosticsStore
  private var isRegistered = false

  init(store: SanitizedDiagnosticsStore) {
    self.store = store
    super.init()
  }

  func start() {
    guard !isRegistered else { return }
    isRegistered = true
    MXMetricManager.shared.add(self)
  }

  func stop() {
    guard isRegistered else { return }
    isRegistered = false
    MXMetricManager.shared.remove(self)
  }

  nonisolated func didReceive(_ payloads: [MXDiagnosticPayload]) {
    let counts = Self.extractCounts(from: payloads)
    let targetStore = store
    Task {
      await Self.recordCounts(counts, into: targetStore)
    }
  }

  private struct PayloadCounts: Sendable {
    let crashCount: Int
    let hangCount: Int
    let cpuCount: Int
    let diskCount: Int
  }

  private nonisolated static func extractCounts(from payloads: [MXDiagnosticPayload])
    -> PayloadCounts
  {
    var crashes = 0
    var hangs = 0
    var cpus = 0
    var disks = 0
    for payload in payloads {
      crashes += payload.crashDiagnostics?.count ?? 0
      hangs += payload.hangDiagnostics?.count ?? 0
      cpus += payload.cpuExceptionDiagnostics?.count ?? 0
      disks += payload.diskWriteExceptionDiagnostics?.count ?? 0
    }
    return PayloadCounts(
      crashCount: crashes, hangCount: hangs, cpuCount: cpus, diskCount: disks)
  }

  private nonisolated static func recordCounts(
    _ counts: PayloadCounts,
    into store: SanitizedDiagnosticsStore
  ) async {
    if counts.crashCount > 0 {
      await store.record(
        module: "metrickit", category: .localStorageOrDevice,
        errorCode: "METRICKIT_CRASH_\(counts.crashCount)")
    }
    if counts.hangCount > 0 {
      await store.record(
        module: "metrickit", category: .localStorageOrDevice,
        errorCode: "METRICKIT_HANG_\(counts.hangCount)")
    }
    if counts.cpuCount > 0 {
      await store.record(
        module: "metrickit", category: .localStorageOrDevice,
        errorCode: "METRICKIT_CPU_\(counts.cpuCount)")
    }
    if counts.diskCount > 0 {
      await store.record(
        module: "metrickit", category: .localStorageOrDevice,
        errorCode: "METRICKIT_DISK_\(counts.diskCount)")
    }
  }
}
