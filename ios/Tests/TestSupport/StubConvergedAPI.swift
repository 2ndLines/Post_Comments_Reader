import ConvergedAPI
import Foundation
import SharedKit
import Synchronization
import Testing

@testable import PostCommentsReader

/// A generated operation as the stub sees it (`Operations.X` already has `id`, `Input`, `Output`).
protocol StubbableOperation {
  associatedtype Input: Sendable
  associatedtype Output: Sendable
  static var id: Swift.String { get }
}

extension Operations.AccountDataExportCreate: StubbableOperation {}
extension Operations.AccountDataExportDownload: StubbableOperation {}
extension Operations.AccountDataExportLatest: StubbableOperation {}
extension Operations.AccountErasure: StubbableOperation {}
extension Operations.AccountFeedbackSubmit: StubbableOperation {}
extension Operations.AccountMe: StubbableOperation {}
extension Operations.AccountPostCanonical: StubbableOperation {}
extension Operations.AccountPosts: StubbableOperation {}
extension Operations.AccountPreferences: StubbableOperation {}
extension Operations.AccountSubscriptionSync: StubbableOperation {}
extension Operations.AuthApple: StubbableOperation {}
extension Operations.AuthEmailCodeSend: StubbableOperation {}
extension Operations.AuthEmailCodeVerify: StubbableOperation {}
extension Operations.AuthLogout: StubbableOperation {}
extension Operations.AuthRefresh: StubbableOperation {}
extension Operations.ClientDiagnosticsBatch: StubbableOperation {}
extension Operations.ComplianceComplaintSubmit: StubbableOperation {}
extension Operations.ComplianceComplaintsList: StubbableOperation {}
extension Operations.FeedPostCanonical: StubbableOperation {}
extension Operations.FeedRecommended: StubbableOperation {}

/// `APIProtocol` double for service tests (ADR 0011): each test stubs the operations it expects with
/// `on(_:_:)`; a call to an operation that was not stubbed records an issue and throws. Inputs are
/// recorded per operation.
final class StubConvergedAPI: APIProtocol, Sendable {
  struct UnstubbedOperation: Error { let id: String }

  private struct State {
    var handlers: [String: any Sendable] = [:]
    var inputs: [String: [any Sendable]] = [:]
    var offline = false
  }

  private let state = Mutex(State())

  func on<Op: StubbableOperation>(
    _: Op.Type, _ handler: @escaping @Sendable (Op.Input) async throws -> Op.Output
  ) {
    state.withLock { $0.handlers[Op.id] = handler }
  }

  /// From now on every operation fails as if the device were offline (`URLError`), stubbed or not.
  func goOffline() {
    state.withLock {
      $0.handlers.removeAll()
      $0.offline = true
    }
  }

  func inputs<Op: StubbableOperation>(of _: Op.Type) -> [Op.Input] {
    state.withLock { ($0.inputs[Op.id] ?? []).compactMap { $0 as? Op.Input } }
  }

  func callCount<Op: StubbableOperation>(of operation: Op.Type) -> Int {
    inputs(of: operation).count
  }

  private func respond<Op: StubbableOperation>(_: Op.Type, _ input: Op.Input) async throws
    -> Op.Output
  {
    let (handler, offline) = state.withLock { current -> ((any Sendable)?, Bool) in
      current.inputs[Op.id, default: []].append(input)
      return (current.handlers[Op.id], current.offline)
    }
    if offline { throw URLError(.notConnectedToInternet) }
    guard let handler = handler as? @Sendable (Op.Input) async throws -> Op.Output else {
      Issue.record("operation \(Op.id) was called but not stubbed")
      throw UnstubbedOperation(id: Op.id)
    }
    return try await handler(input)
  }

  func accountDataExportCreate(_ input: Operations.AccountDataExportCreate.Input) async throws
    -> Operations.AccountDataExportCreate.Output
  { try await respond(Operations.AccountDataExportCreate.self, input) }

  func accountDataExportDownload(_ input: Operations.AccountDataExportDownload.Input) async throws
    -> Operations.AccountDataExportDownload.Output
  { try await respond(Operations.AccountDataExportDownload.self, input) }

  func accountDataExportLatest(_ input: Operations.AccountDataExportLatest.Input) async throws
    -> Operations.AccountDataExportLatest.Output
  { try await respond(Operations.AccountDataExportLatest.self, input) }

  func accountErasure(_ input: Operations.AccountErasure.Input) async throws
    -> Operations.AccountErasure.Output
  { try await respond(Operations.AccountErasure.self, input) }

  func accountFeedbackSubmit(_ input: Operations.AccountFeedbackSubmit.Input) async throws
    -> Operations.AccountFeedbackSubmit.Output
  { try await respond(Operations.AccountFeedbackSubmit.self, input) }

  func accountMe(_ input: Operations.AccountMe.Input) async throws
    -> Operations.AccountMe.Output
  { try await respond(Operations.AccountMe.self, input) }

  func accountPostCanonical(_ input: Operations.AccountPostCanonical.Input) async throws
    -> Operations.AccountPostCanonical.Output
  { try await respond(Operations.AccountPostCanonical.self, input) }

  func accountPosts(_ input: Operations.AccountPosts.Input) async throws
    -> Operations.AccountPosts.Output
  { try await respond(Operations.AccountPosts.self, input) }

  func accountPreferences(_ input: Operations.AccountPreferences.Input) async throws
    -> Operations.AccountPreferences.Output
  { try await respond(Operations.AccountPreferences.self, input) }

  func accountSubscriptionSync(_ input: Operations.AccountSubscriptionSync.Input) async throws
    -> Operations.AccountSubscriptionSync.Output
  { try await respond(Operations.AccountSubscriptionSync.self, input) }

  func authApple(_ input: Operations.AuthApple.Input) async throws
    -> Operations.AuthApple.Output
  { try await respond(Operations.AuthApple.self, input) }

  func authEmailCodeSend(_ input: Operations.AuthEmailCodeSend.Input) async throws
    -> Operations.AuthEmailCodeSend.Output
  { try await respond(Operations.AuthEmailCodeSend.self, input) }

  func authEmailCodeVerify(_ input: Operations.AuthEmailCodeVerify.Input) async throws
    -> Operations.AuthEmailCodeVerify.Output
  { try await respond(Operations.AuthEmailCodeVerify.self, input) }

  func authLogout(_ input: Operations.AuthLogout.Input) async throws
    -> Operations.AuthLogout.Output
  { try await respond(Operations.AuthLogout.self, input) }

  func authRefresh(_ input: Operations.AuthRefresh.Input) async throws
    -> Operations.AuthRefresh.Output
  { try await respond(Operations.AuthRefresh.self, input) }

  func clientDiagnosticsBatch(_ input: Operations.ClientDiagnosticsBatch.Input) async throws
    -> Operations.ClientDiagnosticsBatch.Output
  { try await respond(Operations.ClientDiagnosticsBatch.self, input) }

  func complianceComplaintSubmit(_ input: Operations.ComplianceComplaintSubmit.Input) async throws
    -> Operations.ComplianceComplaintSubmit.Output
  { try await respond(Operations.ComplianceComplaintSubmit.self, input) }

  func complianceComplaintsList(_ input: Operations.ComplianceComplaintsList.Input) async throws
    -> Operations.ComplianceComplaintsList.Output
  { try await respond(Operations.ComplianceComplaintsList.self, input) }

  func feedPostCanonical(_ input: Operations.FeedPostCanonical.Input) async throws
    -> Operations.FeedPostCanonical.Output
  { try await respond(Operations.FeedPostCanonical.self, input) }

  func feedRecommended(_ input: Operations.FeedRecommended.Input) async throws
    -> Operations.FeedRecommended.Output
  { try await respond(Operations.FeedRecommended.self, input) }
}

/// `ConvergedClientProviding` double: hands out one `StubConvergedAPI` and records every client a
/// service asked for, so tests can check region, token and whether the call was HMAC-signed.
final class StubConvergedClients: ConvergedClientProviding, Sendable {
  struct Request: Sendable, Equatable {
    let region: RegionCode
    let accessToken: String?
    let signed: Bool
  }

  let api: StubConvergedAPI
  private let log = Mutex<[Request]>([])

  init(api: StubConvergedAPI = StubConvergedAPI()) {
    self.api = api
  }

  var requests: [Request] { log.withLock { $0 } }

  func client(region: RegionCode, accessToken: String?) -> any APIProtocol {
    log.withLock { $0.append(Request(region: region, accessToken: accessToken, signed: false)) }
    return api
  }

  func signedClient(
    session: StoredBffSession,
    signer: RequestHmacSigner,
    epochMsProvider: @escaping @Sendable () -> Int64
  ) -> any APIProtocol {
    log.withLock {
      $0.append(
        Request(region: session.homeRegion, accessToken: session.accessToken, signed: true))
    }
    return api
  }
}

/// Builders for the generated outputs the stubs return.
enum StubResponses {
  static func apiError(_ code: Components.Schemas.ErrorCode, message: String = "stub")
    -> Components.Schemas.ApiError
  {
    Components.Schemas.ApiError(errorCode: code, message: message, traceId: "tr_stub")
  }

  /// Decodes `json` as a generated type (snake_case keys as on the wire).
  static func decode<T: Decodable>(_: T.Type, _ json: String) throws -> T {
    try JSONDecoder().decode(T.self, from: Data(json.utf8))
  }
}
