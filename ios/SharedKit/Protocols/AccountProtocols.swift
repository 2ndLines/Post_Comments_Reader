import Foundation

public enum AccountSignInMethod: String, Codable, Sendable, Equatable {
  case email = "EMAIL"
  case apple = "APPLE"
}

public struct AccountSummary: Sendable, Equatable {
  public let displayName: String
  public let homeRegion: RegionCode
  public let tier: SubscriptionTier
  public let signInMethod: AccountSignInMethod
  public let accountIdentifier: String?
  public let remainingMc: Int
  public let supportCode: String?

  public init(
    displayName: String,
    homeRegion: RegionCode,
    tier: SubscriptionTier,
    signInMethod: AccountSignInMethod = .email,
    accountIdentifier: String? = nil,
    remainingMc: Int = 0,
    supportCode: String? = nil
  ) {
    self.displayName = displayName
    self.homeRegion = homeRegion
    self.tier = tier
    self.signInMethod = signInMethod
    self.accountIdentifier = accountIdentifier
    self.remainingMc = max(0, remainingMc)
    self.supportCode = supportCode
  }
}

public enum AuthPhase: Sendable, Equatable {
  case signedOut
  case signedIn(AccountSummary)

  public var isSignedIn: Bool {
    if case .signedIn = self { return true }
    return false
  }
}

public enum SignInFailure: Error, Sendable, Equatable, Hashable {
  case invalidEmail
  case invalidCode
  case codeExpired
  case tooManyRequests
  case networkUnavailable
  case serviceUnavailable
  case endpointMismatch
  case regionMismatch
  case securityCheckFailed
  case cancelled
  case rejected
}

public enum AccountErasureFailure: Error, Sendable, Equatable {
  case notSignedIn
  case networkUnavailable
  case storageFailure
}

public struct EmailCodeChallenge: Sendable, Equatable {
  public let resendCooldownSec: Int
  public let issuedAtEpochMs: Int64
  #if DEBUG
    public let devPreviewCode: String?
  #endif

  #if DEBUG
    public init(resendCooldownSec: Int, issuedAtEpochMs: Int64, devPreviewCode: String? = nil) {
      self.resendCooldownSec = resendCooldownSec
      self.issuedAtEpochMs = issuedAtEpochMs
      self.devPreviewCode = devPreviewCode
    }
  #else
    public init(resendCooldownSec: Int, issuedAtEpochMs: Int64) {
      self.resendCooldownSec = resendCooldownSec
      self.issuedAtEpochMs = issuedAtEpochMs
    }
  #endif

  public var countdown: ResendCountdown {
    ResendCountdown(startedAtEpochMs: issuedAtEpochMs, cooldownSec: resendCooldownSec)
  }
}

public struct AppleSignInCredential: Sendable, Equatable, CustomStringConvertible,
  CustomDebugStringConvertible
{
  public let identityToken: Data
  public let authorizationCode: Data

  public init(identityToken: Data, authorizationCode: Data) {
    self.identityToken = identityToken
    self.authorizationCode = authorizationCode
  }

  /// Tokens must never reach logs.
  public var description: String { "AppleSignInCredential(<redacted>)" }
  public var debugDescription: String { description }
}

/// Counts down the resend lock after a code is issued; pure so UI can drive it from any clock.
public struct ResendCountdown: Sendable, Equatable {
  public let startedAtEpochMs: Int64
  public let cooldownSec: Int

  public init(startedAtEpochMs: Int64, cooldownSec: Int) {
    self.startedAtEpochMs = startedAtEpochMs
    self.cooldownSec = cooldownSec
  }

  public func remainingSec(nowEpochMs: Int64) -> Int {
    max(0, cooldownSec - Int(elapsedMs(nowEpochMs: nowEpochMs) / 1_000))
  }

  public func isResendAllowed(nowEpochMs: Int64) -> Bool {
    elapsedMs(nowEpochMs: nowEpochMs) >= Int64(cooldownSec) * 1_000
  }

  private func elapsedMs(nowEpochMs: Int64) -> Int64 {
    max(0, nowEpochMs - startedAtEpochMs)
  }
}

public protocol AccountAuthenticating: Sendable {
  func currentPhase() async -> AuthPhase
  func phaseUpdates() -> AsyncStream<AuthPhase>
  func requestEmailCode(email: String) async throws(SignInFailure) -> EmailCodeChallenge
  func confirmEmailCode(email: String, code: String) async throws(SignInFailure) -> AccountSummary
  func signInWithApple(credential: AppleSignInCredential) async throws(SignInFailure)
    -> AccountSummary
  func signOut() async
  func eraseAccountAndLocalData() async throws(AccountErasureFailure)
}

public struct SiteSessionSummary: Sendable, Equatable, Identifiable {
  public let domain: String
  public let lastSignedInEpochMs: Int64
  public var id: String { domain }

  public init(domain: String, lastSignedInEpochMs: Int64) {
    self.domain = domain
    self.lastSignedInEpochMs = lastSignedInEpochMs
  }
}

/// Site logins live only in the main-app Keychain group; `cookiePayload` is opaque serialized bytes.
public protocol SiteSessionManaging: Sendable {
  func signedInSites() async -> [SiteSessionSummary]
  func siteUpdates() -> AsyncStream<[SiteSessionSummary]>
  func storeSiteLogin(domain: String, cookiePayload: Data, nowEpochMs: Int64)
    async
    throws(StorageSecurityError)
  func signOutOfSite(domain: String) async throws(StorageSecurityError)
}
