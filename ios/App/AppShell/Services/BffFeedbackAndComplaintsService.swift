import ConvergedAPI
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
  }

  func submitFeedback(
    content: String, appVersion: String, osVersion: String, recentTaskIds: [String]
  ) async throws(FeedbackServiceError) -> FeedbackSubmitResult {
    let trimmed = content.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !trimmed.isEmpty, trimmed.count <= 500, recentTaskIds.count <= 5 else {
      throw .invalidPayload
    }
    guard let session = await sessionStore.loadSession() else { throw .notSignedIn }
    let request = Components.Schemas.ClientFeedbackSubmitRequest(
      content: trimmed, appVersion: appVersion, osVersion: osVersion,
      recentTaskIds: recentTaskIds.isEmpty ? nil : recentTaskIds)
    do {
      guard
        case .ok(let success) = try await signedClient(session).accountFeedbackSubmit(
          body: .json(request))
      else { throw FeedbackServiceError.serviceUnavailable }
      let decoded = try success.body.json
      return FeedbackSubmitResult(
        feedbackId: decoded.feedbackId, submittedAtEpochMs: Int64(decoded.submittedAtEpochMs))
    } catch let error as FeedbackServiceError {
      throw error
    } catch {
      switch ConvergedCallFailure(error) {
      case .http(let statusCode, _): throw mapFeedbackHttpError(statusCode: statusCode)
      case .transport: throw .networkUnavailable
      case .decoding: throw .serviceUnavailable
      }
    }
  }

  func submitComplaint(
    category: ComplianceComplaintCategory, taskId: String?, description: String?
  ) async throws(ComplaintServiceError) -> ClientComplaintRecord {
    guard let session = await sessionStore.loadSession() else { throw .notSignedIn }
    guard session.homeRegion == .cnRegion else { throw .notSupportedInRegion }
    let normalizedDesc = description?.trimmingCharacters(in: .whitespacesAndNewlines)
    if let normalizedDesc, normalizedDesc.count > 500 { throw .invalidPayload }
    let normalizedTask = taskId?.trimmingCharacters(in: .whitespacesAndNewlines)
    guard
      let contractCategory = Components.Schemas.ComplianceComplaintCategory(
        rawValue: category.rawValue)
    else { throw .invalidPayload }
    let request = Components.Schemas.ClientComplaintSubmitRequest(
      category: contractCategory,
      taskId: normalizedTask?.isEmpty == true ? nil : normalizedTask,
      description: normalizedDesc?.isEmpty == true ? nil : normalizedDesc)
    do {
      guard
        case .ok(let success) = try await signedClient(session).complianceComplaintSubmit(
          body: .json(request))
      else { throw ComplaintServiceError.serviceUnavailable }
      return try success.body.json.toRecord()
    } catch {
      throw complaintFailure(from: error)
    }
  }

  func listComplaints() async throws(ComplaintServiceError) -> [ClientComplaintRecord] {
    guard let session = await sessionStore.loadSession() else { throw .notSignedIn }
    guard session.homeRegion == .cnRegion else { throw .notSupportedInRegion }
    let client = makeConvergedAPIClient(
      config: config, transport: transport, accessToken: session.accessToken,
      region: session.homeRegion)
    do {
      guard case .ok(let success) = try await client.complianceComplaintsList() else {
        throw ComplaintServiceError.serviceUnavailable
      }
      return try success.body.json.items.map { try $0.toRecord() }
    } catch {
      throw complaintFailure(from: error)
    }
  }

  private func signedClient(_ session: StoredBffSession) -> Client {
    makeSignedConvergedAPIClient(
      config: config, transport: transport, session: session, signer: signer,
      epochMsProvider: epochMsProvider)
  }

  /// One mapping for both complaint routes: service errors pass through, HTTP errors by status
  /// and `error_code`, transport as offline, undecodable or unmappable bodies as unavailable.
  private func complaintFailure(from error: any Error) -> ComplaintServiceError {
    if let failure = error as? ComplaintServiceError { return failure }
    if error is ConvergedAPIMappingError { return .serviceUnavailable }
    switch ConvergedCallFailure(error) {
    case .http(let statusCode, let body):
      return mapComplaintHttpError(statusCode: statusCode, data: body)
    case .transport: return .networkUnavailable
    case .decoding: return .serviceUnavailable
    }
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
