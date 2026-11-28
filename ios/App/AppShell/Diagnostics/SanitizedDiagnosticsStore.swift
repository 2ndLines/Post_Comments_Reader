import CryptoKit
import Foundation
import SharedKit

/// Bounded encrypted queue and local summary store for strictly sanitized client diagnostic events.
/// Rejects raw URLs, email addresses, tokens, cookies, and free-form text by token allowlisting.
actor SanitizedDiagnosticsStore {
  static let defaultMaxEntries = 500
  private static let queueFileName = "diagnostics_queue.enc"
  private static let queueAAD = Data("pcr.diagnostics.queue.v1".utf8)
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
  private let storageDirectory: URL?
  private let encryptionKey: SymmetricKey
  private let encoder = JSONEncoder()
  private let decoder = JSONDecoder()

  private var events: [SanitizedDiagnosticEvent] = []
  private var pendingQueue: [ClientDiagnosticPayload] = []
  private var isShareDiagnosticsEnabled: Bool
  private var hasLoadedPersistedQueue = false

  init(
    maxEntries: Int = SanitizedDiagnosticsStore.defaultMaxEntries,
    epochMsProvider: @escaping @Sendable () -> Int64 = AppServiceContainer.systemEpochMs,
    appVersion: String = SanitizedDiagnosticsStore.resolveAppVersion(),
    osVersion: String = SanitizedDiagnosticsStore.resolveOSVersion(),
    storageDirectory: URL? = nil,
    encryptionKey: SymmetricKey? = nil,
    isShareDiagnosticsEnabled: Bool = true
  ) {
    self.maxEntries = max(1, maxEntries)
    self.epochMsProvider = epochMsProvider
    self.appVersion = Self.sanitizeToken(appVersion, fallback: "unknown", maxLength: 32)
    self.osVersion = Self.sanitizeToken(osVersion, fallback: "iOS", maxLength: 32)
    self.storageDirectory = storageDirectory
    self.encryptionKey = encryptionKey ?? SymmetricKey(size: .bits256)
    self.isShareDiagnosticsEnabled = isShareDiagnosticsEnabled
    if let storageDirectory { Self.prepareProtectedDirectory(storageDirectory) }
  }

  func shareDiagnosticsEnabled() -> Bool { isShareDiagnosticsEnabled }

  func setShareDiagnosticsEnabled(_ enabled: Bool) {
    loadQueueIfNeeded()
    isShareDiagnosticsEnabled = enabled
    guard !enabled else { return }
    pendingQueue.removeAll { $0.kind != .integrityResult }
    persistQueueIfConfigured()
  }

  func enqueue(_ payload: ClientDiagnosticPayload) {
    loadQueueIfNeeded()
    let sanitized = payload.sanitized(fallbackEpochMs: epochMsProvider())
    guard isShareDiagnosticsEnabled || sanitized.kind == .integrityResult else { return }
    pendingQueue.append(sanitized)
    evictNonIntegrityOverflowIfNeeded()
    persistQueueIfConfigured()
  }

  func pendingBatch(maxCount: Int = 100) -> [ClientDiagnosticPayload] {
    loadQueueIfNeeded()
    guard maxCount > 0 else { return [] }
    return Array(pendingQueue.prefix(maxCount))
  }

  func allPendingEvents() -> [ClientDiagnosticPayload] {
    loadQueueIfNeeded()
    return pendingQueue
  }

  func pendingCount() -> Int {
    loadQueueIfNeeded()
    return pendingQueue.count
  }

  func removeUploaded(eventIds: Set<String>) {
    loadQueueIfNeeded()
    guard !eventIds.isEmpty else { return }
    let before = pendingQueue.count
    pendingQueue.removeAll { eventIds.contains($0.eventId) }
    if pendingQueue.count != before { persistQueueIfConfigured() }
  }

  func record(module: String, fault: AppFault) {
    record(
      module: module, category: fault.category, errorCode: fault.errorCode,
      httpStatusCode: fault.httpStatusCode, traceId: fault.traceId)
  }

  func record(
    module: String, category: AppFaultCategory, errorCode: String,
    httpStatusCode: Int? = nil, traceId: String? = nil
  ) {
    let sanitizedModule = Self.sanitizeToken(module, fallback: "app", maxLength: 32)
    let sanitizedCode = Self.sanitizeToken(errorCode, fallback: "UNKNOWN", maxLength: 64)
    let sanitizedTrace = traceId.flatMap { raw -> String? in
      let cleaned = Self.sanitizeToken(raw, fallback: "", maxLength: 64)
      return cleaned.isEmpty ? nil : cleaned
    }
    let event = SanitizedDiagnosticEvent(
      id: UUID().uuidString, timestampEpochMs: epochMsProvider(), module: sanitizedModule,
      category: category, errorCode: sanitizedCode, httpStatusCode: httpStatusCode,
      traceId: sanitizedTrace, appVersion: appVersion, osVersion: osVersion)
    events.append(event)
    if events.count > maxEntries { events.removeFirst(events.count - maxEntries) }
  }

  func recentEvents(limit: Int = 50) -> [SanitizedDiagnosticEvent] {
    guard limit > 0 else { return [] }
    return Array(events.suffix(limit).reversed())
  }

  func clear() {
    loadQueueIfNeeded()
    events.removeAll()
    pendingQueue.removeAll { $0.kind != .integrityResult }
    persistQueueIfConfigured()
  }

  func exportSanitizedSummary(region: RegionCode, check: ConnectivityCheckSnapshot?) -> String {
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
    appendRecentFaultLines(to: &lines)
    return lines.joined(separator: "\n")
  }

  static func sanitizeToken(_ raw: String, fallback: String, maxLength: Int) -> String {
    let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty else { return fallback }
    let lowered = trimmed.lowercased()
    for marker in forbiddenMarkers where lowered.contains(marker) { return "REDACTED" }
    let filtered = trimmed.unicodeScalars.filter { allowedTokenScalars.contains($0) }
    let cleaned = String(String.UnicodeScalarView(filtered)).prefix(maxLength)
    return cleaned.isEmpty ? fallback : String(cleaned)
  }

  private func evictNonIntegrityOverflowIfNeeded() {
    while pendingQueue.count > maxEntries {
      guard let evictIndex = pendingQueue.firstIndex(where: { $0.kind != .integrityResult }) else {
        break
      }
      pendingQueue.remove(at: evictIndex)
    }
  }

  private func loadQueueIfNeeded() {
    guard !hasLoadedPersistedQueue else { return }
    hasLoadedPersistedQueue = true
    guard let fileURL = storageDirectory?.appendingPathComponent(Self.queueFileName),
      FileManager.default.fileExists(atPath: fileURL.path),
      let encrypted = try? Data(contentsOf: fileURL),
      let sealedBox = try? AES.GCM.SealedBox(combined: encrypted),
      let plaintext = try? AES.GCM.open(
        sealedBox, using: encryptionKey, authenticating: Self.queueAAD),
      let decoded = try? decoder.decode([ClientDiagnosticPayload].self, from: plaintext)
    else { return }
    pendingQueue = decoded
  }

  private func persistQueueIfConfigured() {
    guard let fileURL = storageDirectory?.appendingPathComponent(Self.queueFileName),
      let encoded = try? encoder.encode(pendingQueue),
      let sealed = try? AES.GCM.seal(encoded, using: encryptionKey, authenticating: Self.queueAAD),
      let combined = sealed.combined
    else { return }
    try? combined.write(
      to: fileURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    var mutableURL = fileURL
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? mutableURL.setResourceValues(values)
  }

  private func appendRecentFaultLines(to lines: inout [String]) {
    let recent = recentEvents(limit: 20)
    guard !recent.isEmpty else {
      lines.append("events=none")
      return
    }
    lines.append("events_count=\(recent.count)")
    for event in recent {
      let statusText = event.httpStatusCode.map(String.init) ?? "-"
      let traceText = event.traceId ?? "-"
      lines.append(
        "ts_ms=\(event.timestampEpochMs) mod=\(event.module) cat=\(event.category.rawValue) code=\(event.errorCode) http=\(statusText) trace=\(traceText)"
      )
    }
  }

  private static func prepareProtectedDirectory(_ url: URL) {
    try? FileManager.default.createDirectory(
      at: url, withIntermediateDirectories: true,
      attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
    var mutableURL = url
    var values = URLResourceValues()
    values.isExcludedFromBackup = true
    try? mutableURL.setResourceValues(values)
  }

  private static func resolveAppVersion() -> String {
    let short = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
    let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String
    if let short, let build, !short.isEmpty, !build.isEmpty { return "\(short)_\(build)" }
    return short ?? "2.6.0"
  }

  private static func resolveOSVersion() -> String {
    let ver = ProcessInfo.processInfo.operatingSystemVersion
    return "iOS_\(ver.majorVersion).\(ver.minorVersion).\(ver.patchVersion)"
  }
}
