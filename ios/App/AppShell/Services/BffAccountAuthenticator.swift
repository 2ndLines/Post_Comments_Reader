import ConvergedAPI
import Foundation
import SharedKit

/// Production `AccountAuthenticating` backed by Regional BFF `ConvergedApiRoute` and Keychain.
actor BffAccountAuthenticator: AccountAuthenticating {
  static let sessionExpiredMessage = "登录已失效，请重新登录"

  let config: BffRuntimeConfig
  let transport: any StreamingHttpTransport
  let sessionStore: BffSessionStore
  private let signer: RequestHmacSigner
  private let postStore: any EncryptedPostStoring
  private let epochMsProvider: @Sendable () -> Int64
  let networkMonitor: (any NetworkStatusMonitoring)?
  let diagnostics: SanitizedDiagnosticsStore?
  private let siteSessions: (any SiteSessionManaging)?
  let storefrontReader: any StorefrontReading
  private let onEraseLocalState: (@Sendable () async -> Void)?
  private let onSessionExpired: (@Sendable (String) async -> Void)?
  private let encoder = JSONEncoder()
  let decoder = JSONDecoder()

  private(set) var sessionExpiredNotice: String?
  private var continuations: [UUID: AsyncStream<AuthPhase>.Continuation] = [:]

  init(
    config: BffRuntimeConfig, transport: any StreamingHttpTransport, sessionStore: BffSessionStore,
    signer: RequestHmacSigner, postStore: any EncryptedPostStoring,
    epochMsProvider: @escaping @Sendable () -> Int64,
    networkMonitor: (any NetworkStatusMonitoring)? = nil,
    diagnostics: SanitizedDiagnosticsStore? = nil, siteSessions: (any SiteSessionManaging)? = nil,
    onEraseLocalState: (@Sendable () async -> Void)? = nil,
    storefrontReader: any StorefrontReading = StoreKitStorefrontReader(),
    onSessionExpired: (@Sendable (String) async -> Void)? = nil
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
    self.storefrontReader = storefrontReader
    self.onSessionExpired = onSessionExpired
  }

  func currentPhase() async -> AuthPhase {
    if let session = await sessionStore.loadSession() { return .signedIn(session.summary) }
    return .signedOut
  }

  nonisolated func phaseUpdates() -> AsyncStream<AuthPhase> {
    let (stream, continuation) = AsyncStream<AuthPhase>.makeStream()
    let id = UUID()
    Task { await self.register(id, continuation) }
    continuation.onTermination = { [weak self] _ in Task { await self?.removeContinuation(id) } }
    return stream
  }

  func clearSessionExpiredNotice() { sessionExpiredNotice = nil }

  func refreshSessionIfNeeded() async -> Bool {
    guard let existing = await sessionStore.loadSession(), !existing.accessToken.isEmpty else {
      return false
    }
    let client = makeConvergedAPIClient(
      config: config, transport: transport, accessToken: existing.accessToken,
      region: existing.homeRegion)
    do {
      guard case .ok(let success) = try await client.authRefresh() else { return false }
      let updated = try success.body.json.toStoredSession(
        signInMethod: existing.signInMethod ?? .email, accountIdentifier: existing.accountIdentifier
      )
      guard (try? await sessionStore.saveSession(updated)) != nil else { return false }
      sessionExpiredNotice = nil
      broadcast(.signedIn(updated.summary))
      return true
    } catch {
      guard case .http(let status, let body) = ConvergedCallFailure(error) else { return false }
      let code = (try? decoder.decode(BffErrorWire.self, from: body))?.errorCode ?? ""
      if status == 401 || code == ConvergedErrorCode.authRevoked.rawValue {
        sessionExpiredNotice = Self.sessionExpiredMessage
        await signOut()
        await onSessionExpired?(Self.sessionExpiredMessage)
      }
      return false
    }
  }

  func signOut() async {
    let token = await sessionStore.currentAccessToken()
    let region = await sessionStore.currentRegion()
    if !token.isEmpty {
      let client = makeConvergedAPIClient(
        config: config, transport: transport, accessToken: token, region: region)
      _ = try? await client.authLogout()
    }
    await clearAllSiteSessions()
    try? await postStore.performCryptoShredding(scope: .allLocalUserData)
    await finalizeSignedOutState()
  }

  func eraseAccountAndLocalData() async throws(AccountErasureFailure) {
    guard let session = await sessionStore.loadSession() else { throw .notSignedIn }
    let url = routeURL(.accountErasure, region: session.homeRegion)
    let headers = await signer.signRequestAsync(
      method: "DELETE", path: ConvergedApiRoute.accountErasure.rawValue, region: session.homeRegion,
      nowEpochMs: epochMsProvider(), body: Data())
    let status: Int
    do {
      status = try await transport.fetchData(
        url: url, method: "DELETE", headers: headers, body: Data()
      ).statusCode
    } catch {
      let isOnline = await networkMonitor?.isConnected() ?? true
      await diagnostics?.record(
        module: "account_erasure",
        fault: AppFaultClassifier.classify(error: error, isNetworkConnected: isOnline))
      throw .networkUnavailable
    }
    guard (200...299).contains(status) else {
      throw status == 401 ? .notSignedIn : .networkUnavailable
    }
    await clearAllSiteSessions()
    do { try await postStore.performCryptoShredding(scope: .allLocalUserData) } catch {
      throw .storageFailure
    }
    await finalizeSignedOutState()
  }

  private func finalizeSignedOutState() async {
    await onEraseLocalState?()
    await sessionStore.clearSession()
    broadcast(.signedOut)
  }

  private func routeURL(_ route: ConvergedApiRoute, region: RegionCode) -> URL {
    config.makeRouter(for: region).baseURL().appendingPathComponent(route.relativePath)
  }

  private func clearAllSiteSessions() async {
    guard let siteSessions else { return }
    for site in await siteSessions.signedInSites() {
      try? await siteSessions.signOutOfSite(domain: site.domain)
    }
  }

  func completeSignIn(
    _ outcome: Components.Schemas.ClientAuthOutcome, signInMethod: AccountSignInMethod,
    accountIdentifier: String?
  ) async throws(SignInFailure) -> AccountSummary {
    let session = outcome.toStoredSession(
      signInMethod: signInMethod, accountIdentifier: accountIdentifier)
    do { try await sessionStore.saveSession(session) } catch { throw .rejected }
    sessionExpiredNotice = nil
    broadcast(.signedIn(session.summary))
    return session.summary
  }

  func encodeRequest<T: Encodable>(_ value: T) throws(SignInFailure) -> Data {
    guard let encoded = try? encoder.encode(value) else { throw .rejected }
    return encoded
  }

  func postJSON(path: String, body: Data) async throws(SignInFailure)
    -> (statusCode: Int, data: Data)
  {
    let trimmed = path.hasPrefix("/") ? String(path.dropFirst()) : path
    let url = config.makeRouter(for: config.defaultRegion).baseURL().appendingPathComponent(trimmed)
    let headers = [
      "Content-Type": "application/json", "Accept": "application/json",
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
    return BffSignInFailureMapper.map(statusCode: statusCode, errorCode: code)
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
