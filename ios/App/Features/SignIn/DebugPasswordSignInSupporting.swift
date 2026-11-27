import Foundation
import SharedKit

#if DEBUG
  struct DebugTestAccountPreset: Equatable, Identifiable {
    let email: String
    let label: String
    let password: String

    var id: String { email }

    static let defaults: [DebugTestAccountPreset] = [
      DebugTestAccountPreset(
        email: "test_bench@gmail.com", label: "test_bench (PRO)", password: "test123456"),
      DebugTestAccountPreset(
        email: "qa_user1@example.com", label: "qa_user1 (PLUS)", password: "test123456"),
      DebugTestAccountPreset(
        email: "cn_free_5124@pcr.test", label: "cn_free (FREE)", password: "test123456"),
    ]
  }

  /// Debug-only protocol allowing direct sign-in to pre-registered BFF test accounts via `ConvergedApiRoute.authLogin`.
  protocol DebugPasswordSignInSupporting: Sendable {
    func signInWithPassword(email: String, password: String) async throws(SignInFailure)
      -> AccountSummary
  }
#endif
