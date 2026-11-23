import Foundation
import SharedKit

/// Release-build placeholder until the real account service is wired: every call reports no network.
struct UnconfiguredAccountAuthenticator: AccountAuthenticating {
  func currentPhase() async -> AuthPhase { .signedOut }
  func phaseUpdates() -> AsyncStream<AuthPhase> { AsyncStream { $0.finish() } }
  func requestEmailCode(email: String) async throws(SignInFailure) -> EmailCodeChallenge {
    throw .networkUnavailable
  }
  func confirmEmailCode(email: String, code: String) async throws(SignInFailure) -> AccountSummary {
    throw .networkUnavailable
  }
  func signInWithApple(credential: AppleSignInCredential) async throws(SignInFailure)
    -> AccountSummary
  { throw .networkUnavailable }
  func signOut() async {}
  func eraseAccountAndLocalData() async throws(AccountErasureFailure) { throw .notSignedIn }
}

#if DEBUG
  /// Debug-only stand-in: accepts code 123456, keeps the signed-in flag across launches.
  actor DevelopmentAccountAuthenticator: AccountAuthenticating {
    private static let flagKey = "dev.account.signedIn"
    private var continuations: [UUID: AsyncStream<AuthPhase>.Continuation] = [:]
    private let summary = AccountSummary(displayName: "开发账号", homeRegion: .cnRegion, tier: .free)

    func currentPhase() async -> AuthPhase {
      UserDefaults.standard.bool(forKey: Self.flagKey) ? .signedIn(summary) : .signedOut
    }

    nonisolated func phaseUpdates() -> AsyncStream<AuthPhase> {
      let (stream, continuation) = AsyncStream<AuthPhase>.makeStream()
      let id = UUID()
      Task { await self.register(id, continuation) }
      return stream
    }

    private func register(_ id: UUID, _ continuation: AsyncStream<AuthPhase>.Continuation) {
      continuations[id] = continuation
    }

    func requestEmailCode(email: String) async throws(SignInFailure) -> EmailCodeChallenge {
      EmailCodeChallenge(
        resendCooldownSec: 120, issuedAtEpochMs: Int64(Date().timeIntervalSince1970 * 1_000))
    }

    func confirmEmailCode(email: String, code: String) async throws(SignInFailure) -> AccountSummary
    {
      guard code == "123456" else { throw .invalidCode }
      return setSignedIn(true)
    }

    func signInWithApple(credential: AppleSignInCredential) async throws(SignInFailure)
      -> AccountSummary
    { setSignedIn(true) }

    func signOut() async { _ = setSignedIn(false) }
    func eraseAccountAndLocalData() async throws(AccountErasureFailure) { _ = setSignedIn(false) }

    private func setSignedIn(_ isSignedIn: Bool) -> AccountSummary {
      UserDefaults.standard.set(isSignedIn, forKey: Self.flagKey)
      let phase: AuthPhase = isSignedIn ? .signedIn(summary) : .signedOut
      for continuation in continuations.values { continuation.yield(phase) }
      return summary
    }
  }
#endif
