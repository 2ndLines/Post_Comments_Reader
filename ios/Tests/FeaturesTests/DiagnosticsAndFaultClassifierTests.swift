import CryptoKit
import Foundation
import SharedKit
import Testing
import os

@testable import PostCommentsReader

private final class LockedEpochClock: Sendable {
  private let lock: OSAllocatedUnfairLock<Int64>
  init(_ initialMs: Int64) { self.lock = OSAllocatedUnfairLock(initialState: initialMs) }
  func nowMs() -> Int64 { lock.withLock { $0 } }
  func advance(by deltaMs: Int64) { lock.withLock { $0 += deltaMs } }
}

private actor RecordingDiagnosticsTransport: StreamingHttpTransport {
  struct CapturedRequest: Sendable {
    let url: URL
    let method: String
    let headers: [String: String]
    let body: Data?
  }

  private var statusCode: Int
  private var shouldThrowOffline = false
  private var requests: [CapturedRequest] = []

  init(statusCode: Int = 200) {
    self.statusCode = statusCode
  }

  func setStatusCode(_ next: Int) { statusCode = next }
  func setThrowOffline(_ flag: Bool) { shouldThrowOffline = flag }
  func capturedRequests() -> [CapturedRequest] { requests }

  func fetchData(url: URL, method: String, headers: [String: String], body: Data?) async throws
    -> (statusCode: Int, data: Data)
  {
    requests.append(CapturedRequest(url: url, method: method, headers: headers, body: body))
    if shouldThrowOffline {
      throw URLError(.notConnectedToInternet)
    }
    return (statusCode, Data(#"{"accepted_count":1}"#.utf8))
  }

  func openSseStream(url: URL, headers: [String: String], body: Data)
    -> AsyncThrowingStream<Data, Error>
  {
    AsyncThrowingStream { $0.finish() }
  }
}

private actor StubNetworkMonitor: NetworkStatusMonitoring {
  private var connected: Bool
  init(connected: Bool) { self.connected = connected }
  func setConnected(_ value: Bool) { connected = value }
  func isConnected() async -> Bool { connected }
}

private actor StubDiagnosticsTransport: StreamingHttpTransport {
  enum ResponseMode: Sendable {
    case http(statusCode: Int, body: Data)
    case throwURLError(URLError.Code)
  }

  private var mode: ResponseMode
  init(mode: ResponseMode) { self.mode = mode }
  func setMode(_ next: ResponseMode) { mode = next }

  func fetchData(url: URL, method: String, headers: [String: String], body: Data?) async throws
    -> (statusCode: Int, data: Data)
  {
    switch mode {
    case .http(let statusCode, let data):
      return (statusCode, data)
    case .throwURLError(let code):
      throw URLError(code)
    }
  }

  func openSseStream(url: URL, headers: [String: String], body: Data)
    -> AsyncThrowingStream<Data, Error>
  {
    AsyncThrowingStream { $0.finish() }
  }
}

private actor InMemoryDiagKeychain: KeychainStoring {
  private var storage: [String: Data] = [:]

  func saveSecret(_ data: Data, accountKey: String) async throws(StorageSecurityError) {
    storage[accountKey] = data
  }

  func loadSecret(accountKey: String) async throws(StorageSecurityError) -> Data? {
    storage[accountKey]
  }

  func deleteSecret(accountKey: String) async throws(StorageSecurityError) {
    storage.removeValue(forKey: accountKey)
  }

  func wipeAllSecrets() async throws(StorageSecurityError) {
    storage.removeAll()
  }
}

@MainActor
struct DiagnosticsAndFaultClassifierTests {
  @Test func `Classifier distinguishes offline from connection refused and TLS errors`() {
    let offline = AppFaultClassifier.classify(
      error: URLError(.notConnectedToInternet), isNetworkConnected: false)
    #expect(offline.category == .offline)
    #expect(AppFaultClassifier.mapFaultToSignInFailure(offline) == .networkUnavailable)

    let refusedOnline = AppFaultClassifier.classify(
      error: URLError(.cannotConnectToHost), isNetworkConnected: true)
    #expect(refusedOnline.category == .serviceUnavailable)
    #expect(AppFaultClassifier.mapFaultToSignInFailure(refusedOnline) == .serviceUnavailable)

    let refusedOffline = AppFaultClassifier.classify(
      error: URLError(.cannotConnectToHost), isNetworkConnected: false)
    #expect(refusedOffline.category == .offline)

    let tlsErr = AppFaultClassifier.classify(
      error: URLError(.serverCertificateUntrusted), isNetworkConnected: true)
    #expect(tlsErr.category == .securityCheckFailed)
    #expect(AppFaultClassifier.mapFaultToSignInFailure(tlsErr) == .securityCheckFailed)
  }

  @Test func `HTTP status mapping separates auth quota rate-limit and 5xx`() {
    #expect(
      AppFaultClassifier.classifyHttpStatus(401, errorCode: "UNAUTH").category == .authExpired)
    #expect(
      AppFaultClassifier.classifyHttpStatus(402, errorCode: "QUOTA").category == .entitlementOrQuota
    )
    #expect(
      AppFaultClassifier.classifyHttpStatus(403, errorCode: "FORBID").category
        == .entitlementOrQuota)
    #expect(AppFaultClassifier.classifyHttpStatus(429, errorCode: "LIMIT").category == .rateLimited)
    #expect(
      AppFaultClassifier.classifyHttpStatus(503, errorCode: "DOWN").category == .serviceUnavailable)
    #expect(
      AppFaultClassifier.classifyHttpStatus(400, errorCode: "BAD").category == .contractOrData)
    let fault404 = AppFaultClassifier.classifyHttpStatus(404, errorCode: "NOT_FOUND")
    #expect(fault404.category == .contractOrData)
    #expect(AppFaultClassifier.mapFaultToSignInFailure(fault404) == .endpointMismatch)
    let fault405 = AppFaultClassifier.classifyHttpStatus(405, errorCode: "METHOD_NOT_ALLOWED")
    #expect(AppFaultClassifier.mapFaultToSignInFailure(fault405) == .endpointMismatch)
  }

  @Test func `Authenticator reports serviceUnavailable instead of offline on refused or 503`() async
  {
    let keychain = InMemoryDiagKeychain()
    let config = BffRuntimeConfig(
      defaultRegion: .cnRegion,
      baseURL: URL(string: "http://127.0.0.1:8787") ?? FileManager.default.temporaryDirectory,
      allowsLocalPlaintextHTTP: true
    )
    let sessionStore = BffSessionStore(keychain: keychain, defaultRegion: .cnRegion)
    let signer = RequestHmacSigner(
      signingKeyProvider: sessionStore, accessTokenProvider: sessionStore)
    let transport = StubDiagnosticsTransport(mode: .throwURLError(.cannotConnectToHost))
    let network = StubNetworkMonitor(connected: true)
    let store = SanitizedDiagnosticsStore(epochMsProvider: { 1_700_000_000_000 })
    let auth = BffAccountAuthenticator(
      config: config, transport: transport, sessionStore: sessionStore, signer: signer,
      postStore: InMemoryFallbackPostStore(), epochMsProvider: { 1_700_000_000_000 },
      networkMonitor: network, diagnostics: store)

    await #expect(throws: SignInFailure.serviceUnavailable) {
      _ = try await auth.requestEmailCode(email: "test_bench@gmail.com")
    }

    let body503 = Data(#"{"error_code":"UPSTREAM_DOWN","trace_id":"tr_auth_503"}"#.utf8)
    await transport.setMode(.http(statusCode: 503, body: body503))
    await #expect(throws: SignInFailure.serviceUnavailable) {
      _ = try await auth.requestEmailCode(email: "test_bench@gmail.com")
    }

    let events = await store.recentEvents(limit: 10)
    #expect(events.count == 2)
    #expect(events.first?.traceId == "tr_auth_503")
    #expect(events.first?.httpStatusCode == 503)
    let exported = await store.exportSanitizedSummary(region: .cnRegion, check: nil)
    #expect(!exported.contains("test_bench@gmail.com"))
  }

  @Test func `SignInViewModel displays distinct copy for service and TLS failures`() async {
    let auth = FakeAuthenticator(issuedAtEpochMs: 1_000_000)
    let model = SignInViewModel(authenticator: auth, epochMsProvider: { 1_000_000 })
    model.email = "user@example.com"

    await auth.setRequest(.failure(.serviceUnavailable))
    await model.requestCode()
    #expect(model.error?.message == String(appLocalized: "服务暂时不可用，请稍后重试"))

    await auth.setRequest(.failure(.securityCheckFailed))
    await model.requestCode()
    #expect(model.error?.message == String(appLocalized: "安全连接校验失败，请检查系统时间或网络代理"))
  }

  @Test func `SanitizedDiagnosticsStore enforces ring buffer cap and strips PII`() async {
    let store = SanitizedDiagnosticsStore(maxEntries: 3, epochMsProvider: { 1_700_000_000_000 })
    for idx in 1...5 {
      await store.record(
        module: "https://evil.example/post/\(idx)",
        category: .serviceUnavailable,
        errorCode: "user\(idx)@gmail.com",
        httpStatusCode: 502,
        traceId: "Bearer secret_token_\(idx)"
      )
    }
    let recent = await store.recentEvents(limit: 10)
    #expect(recent.count == 3)
    let exported = await store.exportSanitizedSummary(region: .cnRegion, check: nil).lowercased()
    #expect(!exported.contains("http://"))
    #expect(!exported.contains("https://"))
    #expect(!exported.contains("@"))
    #expect(!exported.contains("bearer"))
    #expect(!exported.contains("cookie"))
  }

  @Test func `Regional telemetry policy enables external crash telemetry only for Global-Region`()
    async
  {
    #expect(!RegionalTelemetryPolicy.allowsExternalCrashTelemetry(for: .cnRegion))
    #expect(RegionalTelemetryPolicy.allowsExternalCrashTelemetry(for: .globalRegion))

    let adapter = RegionalCrashTelemetryAdapter(initialRegion: .cnRegion)
    #expect(!(await adapter.isExternalCrashCollectionEnabled()))
    await adapter.applyRegionPolicy(region: .globalRegion)
    #expect(await adapter.isExternalCrashCollectionEnabled())
    await adapter.applyRegionPolicy(region: .cnRegion)
    #expect(!(await adapter.isExternalCrashCollectionEnabled()))
  }

  @Test func `ConnectivityProber distinguishes online device from refused local BFF`() async {
    let keychain = InMemoryDiagKeychain()
    let config = BffRuntimeConfig(
      defaultRegion: .cnRegion,
      baseURL: URL(string: "http://127.0.0.1:8787") ?? FileManager.default.temporaryDirectory,
      allowsLocalPlaintextHTTP: true
    )
    let sessionStore = BffSessionStore(keychain: keychain, defaultRegion: .cnRegion)
    let transport = StubDiagnosticsTransport(mode: .throwURLError(.cannotConnectToHost))
    let network = StubNetworkMonitor(connected: true)
    let store = SanitizedDiagnosticsStore(epochMsProvider: { 1_700_000_000_000 })
    let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_diag_test_\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tempDir) }

    let prober = AppConnectivityProber(
      config: config, transport: transport, sessionStore: sessionStore,
      networkMonitor: network, storageDirectory: tempDir, diagnostics: store,
      epochMsProvider: { 1_700_000_000_000 })

    let failed = await prober.runCheck()
    #expect(failed.networkState == .healthy)
    #expect(failed.serviceState == .failed)
    #expect(failed.storageState == .healthy)
    #expect(failed.serviceSummary == String(appLocalized: "本地服务未启动或连接被拒"))

    await transport.setMode(.http(statusCode: 200, body: Data("{}".utf8)))
    let healthy = await prober.runCheck()
    #expect(healthy.serviceState == .healthy)
    #expect(healthy.serviceLatencyMs == 0)
  }

  @Test func `Encrypted 500-item queue persists and never evicts INTEGRITY_RESULT`() async throws {
    let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_diag_queue_test_\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tempDir) }
    let key = SymmetricKey(size: .bits256)

    #expect(SanitizedDiagnosticsStore.defaultMaxEntries == 500)
    let store = SanitizedDiagnosticsStore(
      maxEntries: 500,
      epochMsProvider: { 1_764_300_000_000 },
      storageDirectory: tempDir,
      encryptionKey: key
    )

    // Enqueue 3 integrity events first, then 505 non-integrity events
    for idx in 1...3 {
      await store.enqueue(
        ClientDiagnosticPayload(
          eventId: "int_event_\(idx)",
          kind: .integrityResult,
          occurredAtEpochMs: 1_764_300_000_000 + Int64(idx),
          resultCode: "HASH_MISMATCH",
          ephemeralTaskId: "task_\(idx)",
          unitSeq: idx
        )
      )
    }
    for idx in 1...505 {
      await store.enqueue(
        ClientDiagnosticPayload(
          eventId: "cap_event_\(idx)",
          kind: .captureResult,
          occurredAtEpochMs: 1_764_300_100_000 + Int64(idx),
          resultCode: "OK",
          siteRuleId: "rule_demo",
          durationMs: 42
        )
      )
    }

    let pending = await store.allPendingEvents()
    #expect(pending.count == 500)
    let integrityIds = Set(pending.filter { $0.kind == .integrityResult }.map(\.eventId))
    #expect(integrityIds == ["int_event_1", "int_event_2", "int_event_3"])
    // Oldest non-integrity events (1..8) evicted, newest (9..505) kept
    #expect(!pending.contains(where: { $0.eventId == "cap_event_1" }))
    #expect(!pending.contains(where: { $0.eventId == "cap_event_8" }))
    #expect(pending.contains(where: { $0.eventId == "cap_event_9" }))
    #expect(pending.contains(where: { $0.eventId == "cap_event_505" }))

    // Verify encrypted persistence on disk (not plaintext) and full reload in fresh store
    let encryptedFile = tempDir.appendingPathComponent("diagnostics_queue.enc")
    let rawDiskData = try Data(contentsOf: encryptedFile)
    let rawDiskText = String(decoding: rawDiskData, as: UTF8.self)
    #expect(!rawDiskText.contains("int_event_1"))
    #expect(!rawDiskText.contains("HASH_MISMATCH"))

    let reloadedStore = SanitizedDiagnosticsStore(
      maxEntries: 500,
      epochMsProvider: { 1_764_300_000_000 },
      storageDirectory: tempDir,
      encryptionKey: key
    )
    #expect(await reloadedStore.pendingCount() == 500)
    let reloadedIntegrity = await reloadedStore.allPendingEvents().filter {
      $0.kind == .integrityResult
    }
    #expect(reloadedIntegrity.count == 3)
  }

  @Test func `Disabling share diagnostics purges non-integrity events`() async {
    let store = SanitizedDiagnosticsStore(epochMsProvider: { 1_764_300_000_000 })
    #expect(await store.shareDiagnosticsEnabled() == true)

    await store.enqueue(
      ClientDiagnosticPayload(
        eventId: "evt_cap_keep_no", kind: .captureResult,
        occurredAtEpochMs: 1_764_300_000_001, resultCode: "OK"))
    await store.enqueue(
      ClientDiagnosticPayload(
        eventId: "evt_int_keep_yes", kind: .integrityResult,
        occurredAtEpochMs: 1_764_300_000_002, resultCode: "HASH_MISMATCH"))
    await store.enqueue(
      ClientDiagnosticPayload(
        eventId: "evt_fb_keep_no", kind: .fallback,
        occurredAtEpochMs: 1_764_300_000_003, resultCode: "OFFLINE"))

    await store.setShareDiagnosticsEnabled(false)
    let remainingAfterDisable = await store.allPendingEvents()
    #expect(remainingAfterDisable.map(\.eventId) == ["evt_int_keep_yes"])

    // New non-integrity event ignored; new integrity event still queued
    await store.enqueue(
      ClientDiagnosticPayload(
        eventId: "evt_prog_ignored", kind: .playbackProgress,
        occurredAtEpochMs: 1_764_300_000_004, resultCode: "REACHED", progressBucketPct: "50"))
    await store.enqueue(
      ClientDiagnosticPayload(
        eventId: "evt_int_second", kind: .integrityResult,
        occurredAtEpochMs: 1_764_300_000_005, resultCode: "AUDIO_MISMATCH"))

    let finalIds = await store.allPendingEvents().map(\.eventId)
    #expect(finalIds == ["evt_int_keep_yes", "evt_int_second"])
  }

  @Test func `Batch uploader honors 100-item cap, 60s interval, and failure retention`()
    async throws
  {
    let clock = LockedEpochClock(1_764_300_000_000)
    let store = SanitizedDiagnosticsStore(epochMsProvider: { clock.nowMs() })
    let keychain = InMemoryDiagKeychain()
    let sessionStore = BffSessionStore(keychain: keychain, defaultRegion: .cnRegion)
    try await sessionStore.saveSession(
      StoredBffSession(
        accountId: "usr_diag_1",
        displayName: "diag",
        homeRegion: .cnRegion,
        tier: .free,
        accessToken: "pcr_diag_bearer_token_123456",
        hmacSigningKey: "pcr_diag_hmac_key_123456"
      )
    )
    let config = BffRuntimeConfig(
      defaultRegion: .cnRegion,
      baseURL: try #require(URL(string: "http://127.0.0.1:8787")),
      allowsLocalPlaintextHTTP: true
    )
    let transport = RecordingDiagnosticsTransport(statusCode: 503)
    let uploader = DiagnosticsBatchUploader(
      store: store,
      config: config,
      transport: transport,
      sessionStore: sessionStore,
      epochMsProvider: { clock.nowMs() }
    )

    for idx in 1...125 {
      await store.enqueue(
        ClientDiagnosticPayload(
          eventId: "batch_evt_\(idx)",
          kind: .playbackProgress,
          occurredAtEpochMs: clock.nowMs() + Int64(idx),
          resultCode: "REACHED",
          progressBucketPct: "50",
          playbackSource: "CLOUD_TTS"
        )
      )
    }

    // Network/5xx failure retains all 125 events
    let failedCount = await uploader.flushIfDue()
    #expect(failedCount == 0)
    #expect(await store.pendingCount() == 125)

    // Switch to 200 OK: drains in 2 batches (100 + 25) to ConvergedApiRoute.clientDiagnosticsBatch
    await transport.setStatusCode(200)
    let uploaded = await uploader.flushIfDue()
    #expect(uploaded == 125)
    #expect(await store.pendingCount() == 0)

    let requests = await transport.capturedRequests()
    #expect(requests.count == 3)  // 1 failed + 2 succeeded
    #expect(requests[1].url.path == ConvergedApiRoute.clientDiagnosticsBatch.rawValue)
    #expect(requests[1].method == ConvergedApiRoute.clientDiagnosticsBatch.method)

    // Enqueue 1 more event: before 60s elapses, flushIfDue() skips; flushNow() (foreground) flushes
    await store.enqueue(
      ClientDiagnosticPayload(
        eventId: "fg_evt_1",
        kind: .fallback,
        occurredAtEpochMs: clock.nowMs() + 5_000,
        resultCode: "OFFLINE"
      )
    )
    clock.advance(by: 30_000)
    #expect(await uploader.flushIfDue() == 0)
    #expect(await store.pendingCount() == 1)

    // Advance past 60s -> flushIfDue uploads
    clock.advance(by: 30_000)
    #expect(await uploader.flushIfDue() == 1)
    #expect(await store.pendingCount() == 0)

    // Foreground flushNow() uploads immediately even before 60s
    await store.enqueue(
      ClientDiagnosticPayload(
        eventId: "fg_evt_2",
        kind: .captureResult,
        occurredAtEpochMs: clock.nowMs() + 1_000,
        resultCode: "OK"
      )
    )
    #expect(await uploader.handleDidBecomeActive() == 1)
    #expect(await store.pendingCount() == 0)
  }
}
