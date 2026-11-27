import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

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
}
