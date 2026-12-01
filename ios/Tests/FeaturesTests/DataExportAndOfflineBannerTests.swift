import ConvergedAPI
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
    let clients = StubConvergedClients()
    let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_export_test_\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tempDir) }

    let service = BffDataExportService(
      clients: clients,
      sessionStore: sessionStore,
      signer: signer,
      epochMsProvider: { 1_764_300_000_000 },
      temporaryDirectory: tempDir
    )

    clients.api.reply(
      Operations.AccountDataExportCreate.self,
      json: """
        {"export_id":"exp_123","status":"READY","requested_at_epoch_ms":1764300000000,"ready_at_epoch_ms":1764300000000,"expires_at_epoch_ms":1764904800000}
        """)

    let created = try await service.requestExport()
    #expect(created.exportId == "exp_123")
    #expect(created.status == .ready)
    // Data-export create is an HMAC v3 route: a signed client for the signed-in session.
    #expect(clients.requests.last?.signed == true)
    #expect(clients.requests.last?.accessToken == "pcr_access_token_export_test_1234")

    // 409 single in-flight conflict (declared; reaches the Output case)
    clients.api.reply(
      Operations.AccountDataExportCreate.self, status: 409,
      json: #"{"error_code":"DATA_EXPORT_IN_PROGRESS","message":"In progress","trace_id":"tr_1"}"#)
    await #expect(throws: DataExportFailure.alreadyInProgress) {
      _ = try await service.requestExport()
    }

    // Latest export: declared 404 returns nil, and so does a 404 whose body is not an ApiError
    clients.api.reply(
      Operations.AccountDataExportLatest.self, status: 404,
      json: #"{"error_code":"RESOURCE_NOT_FOUND","message":"none","trace_id":"tr_2"}"#)
    #expect(try await service.fetchLatestExport() == nil)
    clients.api.reply(Operations.AccountDataExportLatest.self, status: 404, json: "{}")
    #expect(try await service.fetchLatestExport() == nil)

    // Download 403 maps to forbidden
    clients.api.reply(Operations.AccountDataExportDownload.self, status: 403, json: "{}")
    await #expect(throws: DataExportFailure.forbidden) {
      _ = try await service.downloadExportToTemporaryFile(exportId: "exp_other")
    }

    // Download 200 writes temporary archive file and share completion immediately deletes it
    let archiveJson = #"{"account":{"account_id":"usr_export_01"}}"#
    let archiveBytes = Data(archiveJson.utf8)
    clients.api.reply(Operations.AccountDataExportDownload.self, json: archiveJson)
    let tempFileURL = try await service.downloadExportToTemporaryFile(exportId: "exp_123")
    #expect(FileManager.default.fileExists(atPath: tempFileURL.path))
    let diskBytes = try Data(contentsOf: tempFileURL)
    #expect(diskBytes == archiveBytes)
    let downloaded = clients.api.inputs(of: Operations.AccountDataExportDownload.self)
    #expect(downloaded.last?.path.exportId == "exp_123")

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
