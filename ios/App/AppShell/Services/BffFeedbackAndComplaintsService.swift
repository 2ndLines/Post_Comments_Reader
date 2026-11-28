import Foundation
import SharedKit

struct FeedbackSubmitResult: Sendable, Equatable {
  let feedbackId: String
  let submittedAtEpochMs: Int64
}

enum FeedbackServiceError: Error, Sendable, Equatable {
  case notSignedIn
  case invalidPayload
  case networkUnavailable
  case serviceUnavailable
  case endpointMismatch
}

enum ComplianceComplaintCategory: String, Codable, Sendable, Equatable, CaseIterable, Identifiable {
  case illegalContent = "ILLEGAL_CONTENT"
  case infringement = "INFRINGEMENT"
  case synthesisLabel = "SYNTHESIS_LABEL"
  case other = "OTHER"

  var id: String { rawValue }

  var title: String {
    switch self {
    case .illegalContent: return String(appLocalized: "违法违规内容")
    case .infringement: return String(appLocalized: "侵权或不当引用")
    case .synthesisLabel: return String(appLocalized: "合成标识问题")
    case .other: return String(appLocalized: "其他合规问题")
    }
  }
}

enum ComplianceComplaintStatus: String, Codable, Sendable, Equatable {
  case received = "RECEIVED"
  case inReview = "IN_REVIEW"
  case resolved = "RESOLVED"

  var title: String {
    switch self {
    case .received: return String(appLocalized: "已受理")
    case .inReview: return String(appLocalized: "审核中")
    case .resolved: return String(appLocalized: "已办结")
    }
  }
}

struct ClientComplaintRecord: Sendable, Equatable, Identifiable {
  let complaintId: String
  let category: ComplianceComplaintCategory
  let taskId: String?
  let status: ComplianceComplaintStatus
  let resolutionSummary: String?
  let submittedAtEpochMs: Int64
  let updatedAtEpochMs: Int64
  var id: String { complaintId }
}

enum ComplaintServiceError: Error, Sendable, Equatable {
  case notSignedIn
  case notSupportedInRegion
  case invalidPayload
  case networkUnavailable
  case serviceUnavailable
  case endpointMismatch
}

typealias ComplaintSubmitHandler =
  @Sendable (ComplianceComplaintCategory, String?, String?) async throws -> ClientComplaintRecord

protocol FeedbackSubmitting: Sendable {
  func submitFeedback(
    content: String, appVersion: String, osVersion: String, recentTaskIds: [String]
  ) async throws(FeedbackServiceError) -> FeedbackSubmitResult
}

protocol ComplianceComplaintServicing: Sendable {
  func submitComplaint(
    category: ComplianceComplaintCategory, taskId: String?, description: String?
  ) async throws(ComplaintServiceError) -> ClientComplaintRecord
  func listComplaints() async throws(ComplaintServiceError) -> [ClientComplaintRecord]
}

/// Regional BFF client for in-app feedback and CN-Region compliance complaints.
/// Never logs user-entered feedback text, reproduction links, or complaint descriptions.
actor BffFeedbackAndComplaintsService: FeedbackSubmitting, ComplianceComplaintServicing {
  private let config: BffRuntimeConfig
  private let transport: any StreamingHttpTransport
  private let sessionStore: BffSessionStore
  private let signer: RequestHmacSigner
  private let epochMsProvider: @Sendable () -> Int64
  private let encoder: JSONEncoder
  private let decoder: JSONDecoder

  init(
    config: BffRuntimeConfig, transport: any StreamingHttpTransport,
    sessionStore: BffSessionStore, signer: RequestHmacSigner,
    epochMsProvider: @escaping @Sendable () -> Int64
  ) {
    self.config = config
    self.transport = transport
    self.sessionStore = sessionStore
    self.signer = signer
    self.epochMsProvider = epochMsProvider
    let enc = JSONEncoder()
    enc.keyEncodingStrategy = .convertToSnakeCase
    self.encoder = enc
    let dec = JSONDecoder()
    dec.keyDecodingStrategy = .convertFromSnakeCase
    self.decoder = dec
  }

  func submitFeedback(
    content: String, appVersion: String, osVersion: String, recentTaskIds: [String]
  ) async throws(FeedbackServiceError) -> FeedbackSubmitResult {
    let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed.count <= 500, recentTaskIds.count <= 5 else {
      throw .invalidPayload
    }
    guard let session = await sessionStore.loadSession() else { throw .notSignedIn }
    let payload = FeedbackSubmitRequestWire(
      content: trimmed, appVersion: appVersion, osVersion: osVersion,
      recentTaskIds: recentTaskIds.isEmpty ? nil : recentTaskIds)
    guard let body = try? encoder.encode(payload) else { throw .invalidPayload }
    let (status, data): (Int, Data)
    do {
      (status, data) = try await sendSignedPost(
        route: .accountFeedbackSubmit, region: session.homeRegion, body: body)
    } catch { throw .networkUnavailable }
    guard (200...299).contains(status) else { throw mapFeedbackHttpError(statusCode: status) }
    guard let decoded = try? decoder.decode(FeedbackSubmitResponseWire.self, from: data) else {
      throw .serviceUnavailable
    }
    return FeedbackSubmitResult(
      feedbackId: decoded.feedbackId, submittedAtEpochMs: decoded.submittedAtEpochMs)
  }

  func submitComplaint(
    category: ComplianceComplaintCategory, taskId: String?, description: String?
  ) async throws(ComplaintServiceError) -> ClientComplaintRecord {
    guard let session = await sessionStore.loadSession() else { throw .notSignedIn }
    guard session.homeRegion == .cnRegion else { throw .notSupportedInRegion }
    let normalizedDesc = description?.trimmingCharacters(in: .whitespacesAndNewlines)
    if let normalizedDesc, normalizedDesc.count > 500 { throw .invalidPayload }
    let normalizedTask = taskId?.trimmingCharacters(in: .whitespacesAndNewlines)
    let payload = ComplaintSubmitRequestWire(
      category: category.rawValue,
      taskId: normalizedTask?.isEmpty == true ? nil : normalizedTask,
      description: normalizedDesc?.isEmpty == true ? nil : normalizedDesc)
    guard let body = try? encoder.encode(payload) else { throw .invalidPayload }
    let (status, data): (Int, Data)
    do {
      (status, data) = try await sendSignedPost(
        route: .complianceComplaintSubmit, region: session.homeRegion, body: body)
    } catch { throw .networkUnavailable }
    guard (200...299).contains(status) else {
      throw mapComplaintHttpError(statusCode: status, data: data)
    }
    guard let decoded = try? decoder.decode(ComplaintItemWire.self, from: data) else {
      throw .serviceUnavailable
    }
    return decoded.toRecord()
  }

  func listComplaints() async throws(ComplaintServiceError) -> [ClientComplaintRecord] {
    guard let session = await sessionStore.loadSession() else { throw .notSignedIn }
    guard session.homeRegion == .cnRegion else { throw .notSupportedInRegion }
    let route = ConvergedApiRoute.complianceComplaintsList
    let url = config.makeRouter(for: session.homeRegion).baseURL().appendingPathComponent(
      route.relativePath)
    let headers = [
      "Authorization": "Bearer \(session.accessToken)",
      "Accept": "application/json",
      "X-Region-Code": session.homeRegion.rawValue,
    ]
    let (status, data): (Int, Data)
    do {
      (status, data) = try await transport.fetchData(
        url: url, method: route.method, headers: headers, body: nil)
    } catch { throw .networkUnavailable }
    guard (200...299).contains(status) else {
      throw mapComplaintHttpError(statusCode: status, data: data)
    }
    guard let decoded = try? decoder.decode(ComplaintsListResponseWire.self, from: data) else {
      throw .serviceUnavailable
    }
    return decoded.items.map { $0.toRecord() }
  }

  private func sendSignedPost(
    route: ConvergedApiRoute, region: RegionCode, body: Data
  ) async throws -> (Int, Data) {
    let url = config.makeRouter(for: region).baseURL().appendingPathComponent(route.relativePath)
    var headers = await signer.signRequestAsync(
      method: route.method, path: route.rawValue, region: region,
      nowEpochMs: epochMsProvider(), body: body)
    headers["Content-Type"] = "application/json"
    headers["Accept"] = "application/json"
    return try await transport.fetchData(
      url: url, method: route.method, headers: headers, body: body)
  }

  private func mapFeedbackHttpError(statusCode: Int) -> FeedbackServiceError {
    if statusCode == 401 { return .notSignedIn }
    if statusCode == 400 { return .invalidPayload }
    if statusCode == 404 || statusCode == 405 { return .endpointMismatch }
    return .serviceUnavailable
  }

  private func mapComplaintHttpError(statusCode: Int, data: Data) -> ComplaintServiceError {
    let wire = try? JSONDecoder().decode(BffErrorWire.self, from: data)
    if wire?.errorCode == ConvergedErrorCode.complaintNotSupportedInRegion.rawValue
      || statusCode == 403
    {
      return .notSupportedInRegion
    }
    if statusCode == 401 { return .notSignedIn }
    if statusCode == 400 { return .invalidPayload }
    if statusCode == 404 || statusCode == 405 { return .endpointMismatch }
    return .serviceUnavailable
  }
}

private struct FeedbackSubmitRequestWire: Encodable, Sendable {
  let content: String
  let appVersion: String
  let osVersion: String
  let recentTaskIds: [String]?
}

private struct FeedbackSubmitResponseWire: Decodable, Sendable {
  let feedbackId: String
  let submittedAtEpochMs: Int64
}

private struct ComplaintSubmitRequestWire: Encodable, Sendable {
  let category: String
  let taskId: String?
  let description: String?
}

private struct ComplaintItemWire: Decodable, Sendable {
  let complaintId: String
  let category: ComplianceComplaintCategory
  let taskId: String?
  let status: ComplianceComplaintStatus
  let resolutionSummary: String?
  let submittedAtEpochMs: Int64
  let updatedAtEpochMs: Int64
  func toRecord() -> ClientComplaintRecord {
    ClientComplaintRecord(
      complaintId: complaintId, category: category, taskId: taskId, status: status,
      resolutionSummary: resolutionSummary, submittedAtEpochMs: submittedAtEpochMs,
      updatedAtEpochMs: updatedAtEpochMs)
  }
}

private struct ComplaintsListResponseWire: Decodable, Sendable { let items: [ComplaintItemWire] }
