import Foundation
import SharedKit

/// Region-isolated sink implemented only by application targets that permit external telemetry.
@MainActor
public protocol ExternalCrashTelemetrySink: Sendable {
  func configureIfAvailable()
  func applyCollectionEnabled(_ enabled: Bool, region: RegionCode)
  func recordSanitizedNonFatal(_ event: SanitizedDiagnosticEvent)
}

/// Facade forwarding sanitized crash telemetry to the active region-gated sink, if installed.
@MainActor
public enum ExternalCrashTelemetryRuntime {
  private static var activeSink: (any ExternalCrashTelemetrySink)?

  public static func install(_ sink: (any ExternalCrashTelemetrySink)?) {
    activeSink = sink
  }

  public static func configureIfAvailable() {
    activeSink?.configureIfAvailable()
  }

  public static func applyCollectionEnabled(_ enabled: Bool, region: RegionCode) {
    activeSink?.applyCollectionEnabled(enabled, region: region)
  }

  public static func recordSanitizedNonFatal(_ event: SanitizedDiagnosticEvent) {
    activeSink?.recordSanitizedNonFatal(event)
  }
}
