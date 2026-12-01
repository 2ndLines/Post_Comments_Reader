import ConvergedAPI
import Foundation
import SharedKit

/// Sign-in flows over the generated client (D-I): email code, Sign in with Apple.
extension BffAccountAuthenticator {
  func requestEmailCode(email: String) async throws(SignInFailure) -> EmailCodeChallenge {
    let country = StoreKitStorefrontReader.normalize(await storefrontReader.currentCountryCode())
    let request = Components.Schemas.SendEmailCodeRequest(
      email: email, homeRegion: config.defaultRegion.contractValue,
      storefrontCountryCode: country)
    let decoded: Components.Schemas.SendEmailCodeResponse
    do {
      let output = try await signInClient().authEmailCodeSend(body: .json(request))
      guard case .ok(let success) = output else { throw output.failure }
      decoded = try success.body.json
    } catch {
      throw await signInFailure(from: error)
    }
    #if DEBUG
      return EmailCodeChallenge(
        resendCooldownSec: decoded.resendCooldownSec,
        issuedAtEpochMs: Int64(decoded.issuedAtEpochMs), devPreviewCode: decoded.devPreviewCode)
    #else
      return EmailCodeChallenge(
        resendCooldownSec: decoded.resendCooldownSec,
        issuedAtEpochMs: Int64(decoded.issuedAtEpochMs))
    #endif
  }

  func confirmEmailCode(email: String, code: String) async throws(SignInFailure) -> AccountSummary {
    let country = StoreKitStorefrontReader.normalize(await storefrontReader.currentCountryCode())
    let request = Components.Schemas.VerifyEmailCodeRequest(
      email: email, code: code, homeRegion: config.defaultRegion.contractValue,
      storefrontCountryCode: country)
    let outcome: Components.Schemas.ClientAuthOutcome
    do {
      let output = try await signInClient().authEmailCodeVerify(body: .json(request))
      guard case .ok(let success) = output else { throw output.failure }
      outcome = try success.body.json
    } catch {
      throw await signInFailure(from: error)
    }
    return try await completeSignIn(outcome, signInMethod: .email, accountIdentifier: email)
  }

  func signInWithApple(credential: AppleSignInCredential) async throws(SignInFailure)
    -> AccountSummary
  {
    guard let idToken = String(data: credential.identityToken, encoding: .utf8),
      let authCode = String(data: credential.authorizationCode, encoding: .utf8),
      !idToken.isEmpty, !authCode.isEmpty
    else { throw .rejected }
    let country = StoreKitStorefrontReader.normalize(await storefrontReader.currentCountryCode())
    let request = Components.Schemas.AppleSignInRequest(
      identityToken: idToken, authorizationCode: authCode,
      homeRegion: config.defaultRegion.contractValue, storefrontCountryCode: country)
    let outcome: Components.Schemas.ClientAuthOutcome
    do {
      let output = try await signInClient().authApple(body: .json(request))
      guard case .ok(let success) = output else { throw output.failure }
      outcome = try success.body.json
    } catch {
      throw await signInFailure(from: error)
    }
    return try await completeSignIn(outcome, signInMethod: .apple, accountIdentifier: nil)
  }

  /// Unauthenticated client for the sign-in routes in the default region.
  func signInClient() -> Client {
    makeConvergedAPIClient(
      config: config, transport: transport, accessToken: nil, region: config.defaultRegion)
  }

  /// Same mapping as the hand-written requests: HTTP errors by status and `error_code`, transport
  /// errors through `AppFaultClassifier`, undecodable bodies as `.rejected`.
  func signInFailure(from error: any Error) async -> SignInFailure {
    if let failure = error as? SignInFailure { return failure }
    switch ConvergedCallFailure(error) {
    case .http(let statusCode, let body):
      return await mapAndRecordSignInFailure(statusCode: statusCode, data: body)
    case .transport(let underlying):
      let isOnline = await networkMonitor?.isConnected() ?? true
      let classified = AppFaultClassifier.classifySignInTransportError(
        underlying, isNetworkConnected: isOnline)
      await diagnostics?.record(module: "auth", fault: classified.fault)
      return classified.failure
    case .decoding:
      return .rejected
    }
  }
}
