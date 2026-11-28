import Foundation
import SharedKit

/// Production `AccountAuthenticating` implementation backed by Regional BFF `ConvergedApiRoute` auth routes and Keychain.
actor BffAccountAuthenticator: AccountAuthenticating {
  private let config: BffRuntimeConfig
  private let transport: any StreamingHttpTransport
  let sessionStore: BffSessionStore
  private let signer: RequestHmacSigner
  private let postStore: any EncryptedPostStoring
  private let epochMsProvider: @Sendable () -> Int64
  private let networkMonitor: (any NetworkStatusMonitoring)?
  private let diagnostics: SanitizedDiagnosticsStore?
  private let siteSessions: (any SiteSessionManaging)?
  private let onEraseLocalState: (@Sendable () async -> Void)?
  private let encoder = JSONEncoder()
  let decoder = JSONDecoder()

  private var continuations: [UUID: AsyncStream<AuthPhase>.Continuation] = [:]

  init(
    config: BffRuntimeConfig, transport: any StreamingHttpTransport,
    sessionStore: BffSessionStore, signer: RequestHmacSigner,
    postStore: any EncryptedPostStoring, epochMsProvider: @escaping @Sendable () -> Int64,
    networkMonitor: (any NetworkStatusMonitoring)? = nil,
    diagnostics: SanitizedDiagnosticsStore? = nil,
    siteSessions: (any SiteSessionManaging)? = nil,
    onEraseLocalState: (@Sendable () async -> Void)? = nil
  ) {
    self.config = config
    self.transport = transport
    self.sessionStore = sessionStore
    self.signer = signer
    self.postStore = postStore
    self.epochMsProvider = epochMsProvider
    self.networkMonitor = networkMonitor
    self.diagnostics = diagnostics
    self.siteSessions = siteSessions
    self.onEraseLocalState = onEraseLocalState
  }

  func currentPhase() async -> AuthPhase {
    if let session = await sessionStore.loadSession() {
      return .signedIn(session.summary)
    }
    return .signedOut
  }

  nonisolated func phaseUpdates() -> AsyncStream<AuthPhase> {
    let (stream, continuation) = AsyncStream<AuthPhase>.makeStream()
    let id = UUID()
    Task { await self.register(id, continuation) }
    continuation.onTermination = { [weak self] _ in
      Task { await self?.removeContinuation(id) }
    }
    return stream
  }

  func requestEmailCode(email: String) async throws(SignInFailure) -> EmailCodeChallenge {
    let body = try encodeRequest(
      BffSendEmailCodeRequest(email: email, homeRegion: config.defaultRegion))
    let (status, data) = try await postJSON(
      path: ConvergedApiRoute.authEmailCodeSend.rawValue, body: body)
    guard status == 200 else {
      throw await mapAndRecordSignInFailure(statusCode: status, data: data)
    }
    guard let decoded = try? decoder.decode(BffSendEmailCodeResponse.self, from: data) else {
      throw .rejected
    }
    #if DEBUG
      return EmailCodeChallenge(
        resendCooldownSec: decoded.resendCooldownSec, issuedAtEpochMs: decoded.issuedAtEpochMs,
        devPreviewCode: decoded.devPreviewCode)
    #else
      return EmailCodeChallenge(
        resendCooldownSec: decoded.resendCooldownSec, issuedAtEpochMs: decoded.issuedAtEpochMs)
    #endif
  }

  func confirmEmailCode(email: String, code: String) async throws(SignInFailure) -> AccountSummary {
    let body = try encodeRequest(
      BffVerifyEmailCodeRequest(email: email, code: code, homeRegion: config.defaultRegion))
    let (status, data) = try await postJSON(
      path: ConvergedApiRoute.authEmailCodeVerify.rawValue, body: body)
    return try await handleAuthResponse(
      statusCode: status, data: data, signInMethod: .email, accountIdentifier: email)
  }

  func signInWithApple(credential: AppleSignInCredential) async throws(SignInFailure)
    -> AccountSummary
  {
    guard let idToken = String(data: credential.identityToken, encoding: .utf8),
      let authCode = String(data: credential.authorizationCode, encoding: .utf8),
      !idToken.isEmpty, !authCode.isEmpty
    else {
      throw .rejected
    }
    let body = try encodeRequest(
      BffAppleSignInRequest(
        identityToken: idToken, authorizationCode: authCode, homeRegion: config.defaultRegion))
    let (status, data) = try await postJSON(path: ConvergedApiRoute.authApple.rawValue, body: body)
    return try await handleAuthResponse(
      statusCode: status, data: data, signInMethod: .apple, accountIdentifier: nil)
  }

  func signOut() async {
    let token = await sessionStore.currentAccessToken()
    let region = await sessionStore.currentRegion()
    if !token.isEmpty {
      let url = config.makeRouter(for: region).baseURL().appendingPathComponent(
        ConvergedApiRoute.authLogout.relativePath)
      let headers = [
        "Authorization": "Bearer \(token)", "X-Region-Code": region.rawValue,
        "Content-Type": "application/json",
      ]
      _ = try? await transport.fetchData(url: url, method: "POST", headers: headers, body: Data())
    }
    await clearAllSiteSessions()
    try? await postStore.performCryptoShredding(scope: .allLocalUserData)
    await onEraseLocalState?()
    await sessionStore.clearSession()
    broadcast(.signedOut)
  }

  func eraseAccountAndLocalData() async throws(AccountErasureFailure) {
    guard let session = await sessionStore.loadSession() else {
      throw .notSignedIn
    }
    let path = ConvergedApiRoute.accountErasure.rawValue
    let url = config.makeRouter(for: session.homeRegion).baseURL().appendingPathComponent(
      ConvergedApiRoute.accountErasure.relativePath)
    let headers = await signer.signRequestAsync(
      method: "DELETE", path: path, region: session.homeRegion,
      nowEpochMs: epochMsProvider(), body: Data()
    )
    let status: Int
    do {
      status = try await transport.fetchData(
        url: url, method: "DELETE", headers: headers, body: Data()
      ).statusCode
    } catch {
      let isOnline = await networkMonitor?.isConnected() ?? true
      let fault = AppFaultClassifier.classify(error: error, isNetworkConnected: isOnline)
      await diagnostics?.record(module: "account_erasure", fault: fault)
      throw .networkUnavailable
    }
    guard (200...299).contains(status) else {
      throw status == 401 ? .notSignedIn : .networkUnavailable
    }
    await clearAllSiteSessions()
    do {
      try await postStore.performCryptoShredding(scope: .allLocalUserData)
    } catch {
      throw .storageFailure
    }
    await onEraseLocalState?()
    await sessionStore.clearSession()
    broadcast(.signedOut)
  }

  private func clearAllSiteSessions() async {
    guard let siteSessions else { return }
    for site in await siteSessions.signedInSites() {
      try? await siteSessions.signOutOfSite(domain: site.domain)
    }
  }

  private func handleAuthResponse(
    statusCode: Int,
    data: Data,
    signInMethod: AccountSignInMethod,
    accountIdentifier: String?
  ) async throws(SignInFailure) -> AccountSummary {
    guard statusCode == 200 else {
      throw await mapAndRecordSignInFailure(statusCode: statusCode, data: data)
    }
    guard let decoded = try? decoder.decode(BffAuthOutcomeWire.self, from: data) else {
      throw .rejected
    }
    let session = decoded.toStoredSession(
      signInMethod: signInMethod, accountIdentifier: accountIdentifier)
    do {
      try await sessionStore.saveSession(session)
    } catch {
      throw .rejected
    }
    let summary = session.summary
    broadcast(.signedIn(summary))
    return summary
  }

  func encodeRequest<T: Encodable>(_ value: T) throws(SignInFailure) -> Data {
    guard let encoded = try? encoder.encode(value) else {
      throw .rejected
    }
    return encoded
  }

  func postJSON(path: String, body: Data) async throws(SignInFailure)
    -> (statusCode: Int, data: Data)
  {
    let trimmedPath = path.hasPrefix("/") ? String(path.dropFirst()) : path
    let url = config.makeRouter(for: config.defaultRegion).baseURL().appendingPathComponent(
      trimmedPath)
    let headers = [
      "Content-Type": "application/json",
      "Accept": "application/json",
      "X-Region-Code": config.defaultRegion.rawValue,
    ]
    do {
      return try await transport.fetchData(url: url, method: "POST", headers: headers, body: body)
    } catch {
      let isOnline = await networkMonitor?.isConnected() ?? true
      let classified = AppFaultClassifier.classifySignInTransportError(
        error, isNetworkConnected: isOnline)
      await diagnostics?.record(module: "auth", fault: classified.fault)
      throw classified.failure
    }
  }

  func mapAndRecordSignInFailure(statusCode: Int, data: Data) async -> SignInFailure {
    let wire = try? decoder.decode(BffErrorWire.self, from: data)
    let code = wire?.errorCode ?? ""
    let fault = AppFaultClassifier.classifyHttpStatus(
      statusCode, errorCode: code, traceId: wire?.traceId)
    await diagnostics?.record(module: "auth", fault: fault)
    if statusCode == 404 || statusCode == 405 {
      return .endpointMismatch
    }
    if statusCode == 429 || code.contains("RATE_LIMIT") || code.contains("TOO_MANY") {
      return .tooManyRequests
    }
    if code == "INVALID_EMAIL" { return .invalidEmail }
    if code.contains("EXPIRED") { return .codeExpired }
    if code.contains("INVALID_EMAIL_CODE") || code.contains("CODE_MISMATCH") { return .invalidCode }
    if statusCode >= 500 { return .serviceUnavailable }
    return .rejected
  }

  private func register(_ id: UUID, _ continuation: AsyncStream<AuthPhase>.Continuation) async {
    continuations[id] = continuation
    continuation.yield(await currentPhase())
  }

  private func removeContinuation(_ id: UUID) { continuations.removeValue(forKey: id) }

  func broadcast(_ phase: AuthPhase) {
    for continuation in continuations.values { continuation.yield(phase) }
  }
}
