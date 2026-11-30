import ConvergedAPI
import Foundation
import SharedKit

enum DataExportStatus: String, Codable, Sendable, Equatable {
  case pending = "PENDING"
  case ready = "READY"
  case expired = "EXPIRED"
  case failed = "FAILED"
}

struct DataExportRecord: Codable, Sendable, Equatable {
  let exportId: String
  let status: DataExportStatus
  let requestedAtEpochMs: Int64
  let readyAtEpochMs: Int64?
  let expiresAtEpochMs: Int64?

  enum CodingKeys: String, CodingKey {
    case exportId = "export_id"
    case status
    case requestedAtEpochMs = "requested_at_epoch_ms"
    case readyAtEpochMs = "ready_at_epoch_ms"
    case expiresAtEpochMs = "expires_at_epoch_ms"
  }
}

enum DataExportFailure: Error, Sendable, Equatable {
  case notSignedIn
  case alreadyInProgress
  case expiredOrNotFound
  case forbidden
  case networkUnavailable
  case serverError
  case fileWriteFailed
}

protocol DataExportServicing: Sendable {
  func requestExport() async throws(DataExportFailure) -> DataExportRecord
  func fetchLatestExport() async throws(DataExportFailure) -> DataExportRecord?
  func downloadExportToTemporaryFile(exportId: String) async throws(DataExportFailure) -> URL
  nonisolated func cleanupTemporaryExportFile(at fileURL: URL)
}

/// Regional BFF client for personal data export (`IOS-PRIV-03`).
/// All endpoints are sourced from `ConvergedApiRoute`; downloaded temporary files are removed
/// immediately upon share completion via `cleanupTemporaryExportFile(at:)`.
actor BffDataExportService: DataExportServicing {
  private let config: BffRuntimeConfig
  private let transport: any StreamingHttpTransport
  private let sessionStore: BffSessionStore
  private let signer: RequestHmacSigner
  private let epochMsProvider: @Sendable () -> Int64
  private let temporaryDirectory: URL
  private let decoder = JSONDecoder()

  init(
    config: BffRuntimeConfig,
    transport: any StreamingHttpTransport,
    sessionStore: BffSessionStore,
    signer: RequestHmacSigner,
    epochMsProvider: @escaping @Sendable () -> Int64 = AppServiceContainer.systemEpochMs,
    temporaryDirectory: URL = FileManager.default.temporaryDirectory
  ) {
    self.config = config
    self.transport = transport
    self.sessionStore = sessionStore
    self.signer = signer
    self.epochMsProvider = epochMsProvider
    self.temporaryDirectory = temporaryDirectory
  }

  func requestExport() async throws(DataExportFailure) -> DataExportRecord {
    guard let session = await sessionStore.loadSession() else { throw .notSignedIn }
    let client = makeSignedConvergedAPIClient(
      config: config, transport: transport, session: session, signer: signer,
      epochMsProvider: epochMsProvider)
    do {
      guard case .ok(let success) = try await client.accountDataExportCreate() else {
        throw DataExportFailure.serverError
      }
      return try success.body.json.toDomain()
    } catch let error as DataExportFailure {
      throw error
    } catch is ConvergedAPIMappingError {
      throw .serverError
    } catch {
      switch ConvergedCallFailure(error) {
      case .http(let statusCode, let body): throw mapStatusFailure(statusCode, data: body)
      case .transport: throw .networkUnavailable
      case .decoding: throw .serverError
      }
    }
  }

  func fetchLatestExport() async throws(DataExportFailure) -> DataExportRecord? {
    guard let session = await sessionStore.loadSession() else { throw .notSignedIn }
    let client = makeConvergedAPIClient(
      config: config, transport: transport, accessToken: session.accessToken,
      region: session.homeRegion)
    do {
      guard case .ok(let success) = try await client.accountDataExportLatest() else {
        throw DataExportFailure.serverError
      }
      return try success.body.json.toDomain()
    } catch let error as DataExportFailure {
      throw error
    } catch is ConvergedAPIMappingError {
      throw .serverError
    } catch {
      switch ConvergedCallFailure(error) {
      case .http(404, _): return nil
      case .http(let statusCode, let body): throw mapStatusFailure(statusCode, data: body)
      case .transport: throw .networkUnavailable
      case .decoding: throw .serverError
      }
    }
  }

  func downloadExportToTemporaryFile(exportId: String) async throws(DataExportFailure) -> URL {
    guard let session = await sessionStore.loadSession() else { throw .notSignedIn }
    let route = ConvergedApiRoute.accountDataExportDownload
    let relativePath = route.relativePath(substituting: ["exportId": exportId])
    let url = config.makeRouter(for: session.homeRegion).baseURL().appendingPathComponent(
      relativePath)
    let headers = bearerHeaders(token: session.accessToken, region: session.homeRegion)
    let (status, data) = try await performRequest(
      url: url, method: route.method, headers: headers, body: nil)
    guard (200...299).contains(status) else { throw mapStatusFailure(status, data: data) }
    return try writeTemporaryArchive(data: data, exportId: exportId)
  }

  nonisolated func cleanupTemporaryExportFile(at fileURL: URL) {
    try? FileManager.default.removeItem(at: fileURL)
  }

  // MARK: - Private Helpers

  private func bearerHeaders(token: String, region: RegionCode) -> [String: String] {
    [
      "Authorization": "Bearer \(token)",
      "X-Region-Code": region.rawValue,
      "Accept": "application/json",
    ]
  }

  private func performRequest(
    url: URL, method: String, headers: [String: String], body: Data?
  ) async throws(DataExportFailure) -> (statusCode: Int, data: Data) {
    do {
      return try await transport.fetchData(url: url, method: method, headers: headers, body: body)
    } catch {
      throw .networkUnavailable
    }
  }

  private func mapStatusFailure(_ statusCode: Int, data: Data) -> DataExportFailure {
    let wire = try? decoder.decode(BffErrorWire.self, from: data)
    if statusCode == 409 || wire?.errorCode == ConvergedErrorCode.dataExportInProgress.rawValue {
      return .alreadyInProgress
    }
    switch statusCode {
    case 401: return .notSignedIn
    case 403: return .forbidden
    case 404: return .expiredOrNotFound
    default: return .serverError
    }
  }

  private func writeTemporaryArchive(data: Data, exportId: String) throws(DataExportFailure) -> URL
  {
    let safeId = SanitizedDiagnosticsStore.sanitizeToken(
      exportId, fallback: "export", maxLength: 32)
    let suffix = UUID().uuidString.prefix(8).lowercased()
    let fileURL = temporaryDirectory.appendingPathComponent("pcr_data_\(safeId)_\(suffix).json")
    do {
      try FileManager.default.createDirectory(
        at: temporaryDirectory, withIntermediateDirectories: true)
      try data.write(
        to: fileURL, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
      var mutableURL = fileURL
      var values = URLResourceValues()
      values.isExcludedFromBackup = true
      try? mutableURL.setResourceValues(values)
      return fileURL
    } catch {
      throw .fileWriteFailed
    }
  }
}
