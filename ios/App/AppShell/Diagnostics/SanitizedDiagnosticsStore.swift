import Foundation
import SharedKit
import UIKit

/// Bounded ring-buffer store for strictly sanitized client diagnostic events.
/// Rejects raw URLs, email addresses, tokens, cookies, and free-form text by whitelisting tokens.
actor SanitizedDiagnosticsStore {
  static let defaultMaxEntries = 100
  private static let forbiddenMarkers = [
    "http://", "https://", "@", "cookie", "bearer", "password", "token=", "authorization",
  ]
  private static let allowedTokenScalars = CharacterSet(
    charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.-"
  )

  private let maxEntries: Int
  private let epochMsProvider: @Sendable () -> Int64
  private let appVersion: String
  private let osVersion: String
  private var events: [SanitizedDiagnosticEvent] = []

  init(
    maxEntries: Int = SanitizedDiagnosticsStore.defaultMaxEntries,
    epochMsProvider: @escaping @Sendable () -> Int64 = AppServiceContainer.systemEpochMs,
    appVersion: String = SanitizedDiagnosticsStore.resolveAppVersion(),
    osVersion: String = SanitizedDiagnosticsStore.resolveOSVersion()
  ) {
    self.maxEntries = max(1, maxEntries)
    self.epochMsProvider = epochMsProvider
    self.appVersion = Self.sanitizeToken(appVersion, fallback: "unknown", maxLength: 32)
    self.osVersion = Self.sanitizeToken(osVersion, fallback: "iOS", maxLength: 32)
  }

  func record(module: String, fault: AppFault) {
    record(
      module: module,
      category: fault.category,
      errorCode: fault.errorCode,
      httpStatusCode: fault.httpStatusCode,
      traceId: fault.traceId
    )
  }

  func record(
    module: String,
    category: AppFaultCategory,
    errorCode: String,
    httpStatusCode: Int? = nil,
    traceId: String? = nil
  ) {
    let sanitizedModule = Self.sanitizeToken(module, fallback: "app", maxLength: 32)
    let sanitizedCode = Self.sanitizeToken(errorCode, fallback: "UNKNOWN", maxLength: 64)
    let sanitizedTrace = traceId.flatMap { raw -> String? in
      let cleaned = Self.sanitizeToken(raw, fallback: "", maxLength: 64)
      return cleaned.isEmpty ? nil : cleaned
    }
    let event = SanitizedDiagnosticEvent(
      id: UUID().uuidString,
      timestampEpochMs: epochMsProvider(),
      module: sanitizedModule,
      category: category,
      errorCode: sanitizedCode,
      httpStatusCode: httpStatusCode,
      traceId: sanitizedTrace,
      appVersion: appVersion,
      osVersion: osVersion
    )
    events.append(event)
    if events.count > maxEntries {
      events.removeFirst(events.count - maxEntries)
    }
  }

  func recentEvents(limit: Int = 50) -> [SanitizedDiagnosticEvent] {
    guard limit > 0 else { return [] }
    return Array(events.suffix(limit).reversed())
  }

  func clear() {
    events.removeAll()
  }

  func exportSanitizedSummary(
    region: RegionCode,
    check: ConnectivityCheckSnapshot?
  ) -> String {
    var lines = [
      "PostCommentsReader Sanitized Diagnostics",
      "app_version=\(appVersion) os_version=\(osVersion)",
      "region=\(region.rawValue) telemetry=\(RegionalTelemetryPolicy.policyCode(for: region))",
    ]
    if let check {
      let latency = check.serviceLatencyMs.map { "\($0)ms" } ?? "n/a"
      lines.append(
        "self_check network=\(check.networkState.rawValue) service=\(check.serviceState.rawValue) latency_ms=\(latency) storage=\(check.storageState.rawValue)"
      )
    }
    let recent = recentEvents(limit: 20)
    if recent.isEmpty {
      lines.append("events=none")
    } else {
      lines.append("events_count=\(recent.count)")
      for event in recent {
        let statusText = event.httpStatusCode.map(String.init) ?? "-"
        let traceText = event.traceId ?? "-"
        lines.append(
          "ts_ms=\(event.timestampEpochMs) mod=\(event.module) cat=\(event.category.rawValue) code=\(event.errorCode) http=\(statusText) trace=\(traceText)"
        )
      }
    }
    return lines.joined(separator: "\n")
  }

  static func sanitizeToken(_ raw: String, fallback: String, maxLength: Int) -> String {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return fallback }
    let lowered = trimmed.lowercased()
    for marker in forbiddenMarkers where lowered.contains(marker) {
      return fallback.isEmpty ? "REDACTED" : "REDACTED"
    }
    let filteredScalars = trimmed.unicodeScalars.filter { allowedTokenScalars.contains($0) }
    let cleaned = String(String.UnicodeScalarView(filteredScalars)).prefix(maxLength)
    return cleaned.isEmpty ? fallback : String(cleaned)
  }

  private static func resolveAppVersion() -> String {
    let short = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
    if let short, let build, !short.isEmpty, !build.isEmpty {
      return "\(short)_\(build)"
    }
    return short ?? "2.6.0"
  }

  private static func resolveOSVersion() -> String {
    let ver = ProcessInfo.processInfo.operatingSystemVersion
    return "iOS_\(ver.majorVersion).\(ver.minorVersion).\(ver.patchVersion)"
  }
}
