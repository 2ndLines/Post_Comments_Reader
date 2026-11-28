import Foundation
import SharedKit

/// Strict 4-kind diagnostic event allowlist matching `@pcr/contracts` (`IOS-DIAG-01`).
enum ClientDiagnosticKind: String, Codable, Sendable, Equatable, CaseIterable {
  case captureResult = "CAPTURE_RESULT"
  case integrityResult = "INTEGRITY_RESULT"
  case playbackProgress = "PLAYBACK_PROGRESS"
  case fallback = "FALLBACK"
}

/// Strictly allowlisted diagnostic payload queued for encrypted storage and batch upload.
/// Never carries post body, comments, raw URLs, email, or site credentials.
struct ClientDiagnosticPayload: Codable, Sendable, Equatable, Identifiable {
  private static let validProgressBuckets: Set<String> = ["25", "50", "75", "100"]
  private static let validPlaybackSources: Set<String> = ["CLOUD_TTS", "LOCAL_TTS"]

  let eventId: String
  let kind: ClientDiagnosticKind
  let occurredAtEpochMs: Int64
  let resultCode: String
  let siteRuleId: String?
  let durationMs: Int?
  let foreground: Bool?
  let ephemeralTaskId: String?
  let unitSeq: Int?
  let progressBucketPct: String?
  let playbackSource: String?

  var id: String { eventId }

  init(
    eventId: String = UUID().uuidString,
    kind: ClientDiagnosticKind,
    occurredAtEpochMs: Int64,
    resultCode: String,
    siteRuleId: String? = nil,
    durationMs: Int? = nil,
    foreground: Bool? = nil,
    ephemeralTaskId: String? = nil,
    unitSeq: Int? = nil,
    progressBucketPct: String? = nil,
    playbackSource: String? = nil
  ) {
    self.eventId = eventId
    self.kind = kind
    self.occurredAtEpochMs = occurredAtEpochMs
    self.resultCode = resultCode
    self.siteRuleId = siteRuleId
    self.durationMs = durationMs
    self.foreground = foreground
    self.ephemeralTaskId = ephemeralTaskId
    self.unitSeq = unitSeq
    self.progressBucketPct = progressBucketPct
    self.playbackSource = playbackSource
  }

  func sanitized(fallbackEpochMs: Int64) -> ClientDiagnosticPayload {
    let bucket = progressBucketPct.flatMap { Self.validProgressBuckets.contains($0) ? $0 : nil }
    let source = playbackSource.flatMap { Self.validPlaybackSources.contains($0) ? $0 : nil }
    let safeEpoch = max(0, occurredAtEpochMs > 0 ? occurredAtEpochMs : fallbackEpochMs)
    return ClientDiagnosticPayload(
      eventId: SanitizedDiagnosticsStore.sanitizeToken(
        eventId, fallback: UUID().uuidString, maxLength: 64),
      kind: kind,
      occurredAtEpochMs: safeEpoch,
      resultCode: SanitizedDiagnosticsStore.sanitizeToken(
        resultCode, fallback: "UNKNOWN", maxLength: 64),
      siteRuleId: siteRuleId.map {
        SanitizedDiagnosticsStore.sanitizeToken($0, fallback: "unknown", maxLength: 64)
      },
      durationMs: durationMs.map { max(0, $0) },
      foreground: foreground,
      ephemeralTaskId: ephemeralTaskId.map {
        SanitizedDiagnosticsStore.sanitizeToken($0, fallback: "unknown", maxLength: 64)
      },
      unitSeq: unitSeq.map { max(0, $0) },
      progressBucketPct: bucket,
      playbackSource: source
    )
  }

  enum CodingKeys: String, CodingKey {
    case eventId = "event_id"
    case kind
    case occurredAtEpochMs = "occurred_at_epoch_ms"
    case resultCode = "result_code"
    case siteRuleId = "site_rule_id"
    case durationMs = "duration_ms"
    case foreground
    case ephemeralTaskId = "ephemeral_task_id"
    case unitSeq = "unit_seq"
    case progressBucketPct = "progress_bucket_pct"
    case playbackSource = "playback_source"
  }
}

private struct ClientDiagnosticsBatchWireRequest: Encodable, Sendable {
  let events: [ClientDiagnosticPayload]
}

/// Flushes queued allowlisted diagnostic events in batches of up to 100 every 60 seconds
/// (`60_000 ms`) and immediately on foreground resume (`IOS-DIAG-02`).
actor DiagnosticsBatchUploader {
  static let defaultFlushIntervalMs: Int64 = 60_000
  static let maxBatchSize = 100

  private let store: SanitizedDiagnosticsStore
  private let config: BffRuntimeConfig
  private let transport: any StreamingHttpTransport
  private let sessionStore: BffSessionStore
  private let flushIntervalMs: Int64
  private let epochMsProvider: @Sendable () -> Int64
  private let encoder = JSONEncoder()

  private var lastFlushEpochMs: Int64?
  private var isFlushing = false

  init(
    store: SanitizedDiagnosticsStore,
    config: BffRuntimeConfig,
    transport: any StreamingHttpTransport,
    sessionStore: BffSessionStore,
    flushIntervalMs: Int64 = DiagnosticsBatchUploader.defaultFlushIntervalMs,
    epochMsProvider: @escaping @Sendable () -> Int64 = AppServiceContainer.systemEpochMs
  ) {
    self.store = store
    self.config = config
    self.transport = transport
    self.sessionStore = sessionStore
    self.flushIntervalMs = max(1_000, flushIntervalMs)
    self.epochMsProvider = epochMsProvider
  }

  func lastFlushTimestampMs() -> Int64? {
    lastFlushEpochMs
  }

  /// Flushes pending events only when `flushIntervalMs` (60s) has elapsed since the previous flush.
  @discardableResult
  func flushIfDue() async -> Int {
    let nowMs = epochMsProvider()
    if let lastFlushEpochMs, nowMs - lastFlushEpochMs < flushIntervalMs {
      return 0
    }
    return await flushNow()
  }

  /// Immediately drains queued allowlisted diagnostic batches (e.g., on foreground resume).
  @discardableResult
  func flushNow() async -> Int {
    guard !isFlushing else { return 0 }
    isFlushing = true
    defer { isFlushing = false }

    let token = await sessionStore.currentAccessToken()
    guard !token.isEmpty else { return 0 }
    let region = await sessionStore.currentRegion()
    let route = ConvergedApiRoute.clientDiagnosticsBatch
    let url = config.makeRouter(for: region).baseURL().appendingPathComponent(route.relativePath)

    var totalUploaded = 0
    while true {
      let batch = await store.pendingBatch(maxCount: Self.maxBatchSize)
      guard !batch.isEmpty else { break }
      guard
        await uploadSingleBatch(batch, to: url, method: route.method, token: token, region: region)
      else {
        break
      }
      await store.removeUploaded(eventIds: Set(batch.map(\.eventId)))
      totalUploaded += batch.count
      lastFlushEpochMs = epochMsProvider()
    }
    return totalUploaded
  }

  @discardableResult
  func handleDidBecomeActive() async -> Int {
    await flushNow()
  }

  private func uploadSingleBatch(
    _ batch: [ClientDiagnosticPayload],
    to url: URL,
    method: String,
    token: String,
    region: RegionCode
  ) async -> Bool {
    guard let body = try? encoder.encode(ClientDiagnosticsBatchWireRequest(events: batch)) else {
      return false
    }
    let headers = [
      "Authorization": "Bearer \(token)",
      "X-Region-Code": region.rawValue,
      "Content-Type": "application/json",
      "Accept": "application/json",
    ]
    do {
      let (statusCode, _) = try await transport.fetchData(
        url: url, method: method, headers: headers, body: body)
      return (200...299).contains(statusCode)
    } catch {
      return false
    }
  }
}
