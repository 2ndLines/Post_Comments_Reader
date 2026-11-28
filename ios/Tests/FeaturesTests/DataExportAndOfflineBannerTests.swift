import CryptoKit
import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

private actor InMemoryExportKeychain: KeychainStoring {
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

private actor StubDataExportTransport: StreamingHttpTransport {
  struct RecordedCall: Sendable {
    let url: URL
    let method: String
    let headers: [String: String]
    let body: Data?
  }

  private var nextResponse: (statusCode: Int, data: Data) = (200, Data())
  private var shouldFailNetwork = false
  private var calls: [RecordedCall] = []

  func setResponse(statusCode: Int, data: Data) {
    nextResponse = (statusCode, data)
    shouldFailNetwork = false
  }

  func setNetworkFailure(_ flag: Bool) {
    shouldFailNetwork = flag
  }

  func recordedCalls() -> [RecordedCall] { calls }

  func fetchData(url: URL, method: String, headers: [String: String], body: Data?) async throws
    -> (statusCode: Int, data: Data)
  {
    calls.append(RecordedCall(url: url, method: method, headers: headers, body: body))
    if shouldFailNetwork {
      throw URLError(.notConnectedToInternet)
    }
    return nextResponse
  }

  func openSseStream(url: URL, headers: [String: String], body: Data)
    -> AsyncThrowingStream<Data, Error>
  {
    AsyncThrowingStream { $0.finish() }
  }
}

@MainActor
struct DataExportAndOfflineBannerTests {
  private func makeSessionStore() async throws -> BffSessionStore {
    let keychain = InMemoryExportKeychain()
    let store = BffSessionStore(keychain: keychain, defaultRegion: .cnRegion)
    try await store.saveSession(
      StoredBffSession(
        accountId: "usr_export_01",
        displayName: "tester",
        homeRegion: .cnRegion,
        tier: .plus,
        accessToken: "pcr_access_token_export_test_1234",
        hmacSigningKey: "pcr_hmac_signing_key_export_test_5678",
        signInMethod: .email,
        accountIdentifier: "t***@example.com",
        remainingMc: 120_000,
        supportCode: "SUP-EXP001"
      )
    )
    return store
  }

  @Test func `DataExportService signs create, maps errors, downloads, and cleans temp file`()
    async throws
  {
    let sessionStore = try await makeSessionStore()
    let signer = RequestHmacSigner(
      signingKeyProvider: sessionStore, accessTokenProvider: sessionStore)
    let transport = StubDataExportTransport()
    let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_export_test_\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tempDir) }

    let config = BffRuntimeConfig(
      defaultRegion: .cnRegion,
      baseURL: try #require(URL(string: "http://127.0.0.1:8787")),
      allowsLocalPlaintextHTTP: true
    )
    let service = BffDataExportService(
      config: config,
      transport: transport,
      sessionStore: sessionStore,
      signer: signer,
      epochMsProvider: { 1_764_300_000_000 },
      temporaryDirectory: tempDir
    )

    let readyJson = Data(
      """
      {"export_id":"exp_123","status":"READY","requested_at_epoch_ms":1764300000000,"ready_at_epoch_ms":1764300000000,"expires_at_epoch_ms":1764904800000}
      """.utf8
    )
    await transport.setResponse(statusCode: 200, data: readyJson)

    let created = try await service.requestExport()
    #expect(created.exportId == "exp_123")
    #expect(created.status == .ready)

    let callsAfterCreate = await transport.recordedCalls()
    let createCall = try #require(callsAfterCreate.last)
    #expect(createCall.method == ConvergedApiRoute.accountDataExportCreate.method)
    #expect(createCall.url.path == ConvergedApiRoute.accountDataExportCreate.rawValue)
    #expect(createCall.headers["X-Payload-HMAC"] != nil)
    #expect(createCall.headers["Authorization"] == "Bearer pcr_access_token_export_test_1234")

    // 409 single in-flight conflict
    let conflictJson = Data(
      #"{"error_code":"DATA_EXPORT_IN_PROGRESS","message":"In progress","trace_id":"tr_1"}"#.utf8)
    await transport.setResponse(statusCode: 409, data: conflictJson)
    await #expect(throws: DataExportFailure.alreadyInProgress) {
      _ = try await service.requestExport()
    }

    // Latest export 404 returns nil
    await transport.setResponse(statusCode: 404, data: Data("{}".utf8))
    let latestNil = try await service.fetchLatestExport()
    #expect(latestNil == nil)

    // Download 403 maps to forbidden
    await transport.setResponse(statusCode: 403, data: Data("{}".utf8))
    await #expect(throws: DataExportFailure.forbidden) {
      _ = try await service.downloadExportToTemporaryFile(exportId: "exp_other")
    }

    // Download 200 writes temporary archive file and share completion immediately deletes it
    let archiveBytes = Data(#"{"account":{"account_id":"usr_export_01"}}"#.utf8)
    await transport.setResponse(statusCode: 200, data: archiveBytes)
    let tempFileURL = try await service.downloadExportToTemporaryFile(exportId: "exp_123")
    #expect(FileManager.default.fileExists(atPath: tempFileURL.path))
    let diskBytes = try Data(contentsOf: tempFileURL)
    #expect(diskBytes == archiveBytes)

    // ViewModel share completion invokes cleanupTemporaryExportFile(at:) immediately
    let viewModel = DataExportViewModel(
      service: service, epochMsProvider: { 1_764_300_000_000 })
    viewModel.handleShareCompleted(fileURL: tempFileURL)
    #expect(!FileManager.default.fileExists(atPath: tempFileURL.path))
  }

  @Test func `SettingsPreferences defaults share diagnostics toggle to enabled`() {
    let prefs = SettingsPreferences()
    #expect(prefs.isShareDiagnosticsEnabled == true)
  }

  @Test func `Offline banner appears when offline and auto-dismisses when online`() {
    let offlineBanners = ServiceStatusBannerResolver.activeBanners(
      for: HomeServiceStatus(isOffline: true))
    #expect(offlineBanners.count == 1)
    #expect(offlineBanners.first?.kind == .offline)
    #expect(
      offlineBanners.first?.message == String(appLocalized: "当前离线，正在播放已缓存内容或使用本机语音"))

    let onlineBanners = ServiceStatusBannerResolver.activeBanners(
      for: HomeServiceStatus(isOffline: false))
    #expect(onlineBanners.isEmpty)
  }

  @Test func `Section 6 resolver maps maintenance, cross-lang disabled, and FUP reset time`()
    throws
  {
    let utcZone = try #require(TimeZone(identifier: "UTC"))
    let locale = Locale(identifier: "zh_CN")
    // 2026-11-29 00:00:00 UTC -> epoch ms 1795910400000
    let resetEpochMs: Int64 = 1_795_910_400_000

    let status = HomeServiceStatus(
      isOffline: false,
      isServiceMaintenance: true,
      isCrossLangDisabled: true,
      dailyFupResetAtEpochMs: resetEpochMs
    )
    let banners = ServiceStatusBannerResolver.activeBanners(
      for: status, locale: locale, timeZone: utcZone)
    #expect(banners.count == 3)

    #expect(
      banners[0].message == String(appLocalized: "服务维护中，可继续收听已缓存内容或使用本机语音"))
    #expect(banners[1].message == String(appLocalized: "暂时只能用本机翻译朗读"))

    let expectedLocalTime = ServiceStatusBannerResolver.formatLocalResetTime(
      resetAtEpochMs: resetEpochMs, locale: locale, timeZone: utcZone)
    #expect(banners[2].message.contains("今日生成次数已达上限"))
    #expect(banners[2].message.contains(expectedLocalTime))

    // Also verify ConvergedErrorCode unified mapping
    let maintenanceFromCode = ServiceStatusBannerResolver.banner(for: .serviceMaintenance)
    #expect(maintenanceFromCode?.kind == .serviceMaintenance)
    let crossLangFromCode = ServiceStatusBannerResolver.banner(for: .crossLangDisabled)
    #expect(crossLangFromCode?.kind == .crossLangDisabled)
    let fupFromCode = ServiceStatusBannerResolver.banner(
      for: .dailyFupExceeded, resetAtEpochMs: resetEpochMs, locale: locale, timeZone: utcZone)
    #expect(fupFromCode?.message.contains(expectedLocalTime) == true)
  }
}
