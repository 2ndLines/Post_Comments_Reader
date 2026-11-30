import ConvergedAPI
import Foundation
import SharedKit

#if DEBUG
  extension BffAccountAuthenticator: DebugPasswordSignInSupporting {
    func signInWithPassword(email: String, password: String) async throws(SignInFailure)
      -> AccountSummary
    {
      let body = try encodeRequest(BffPasswordLoginRequest(email: email, password: password))
      let (status, data) = try await postJSON(
        path: ConvergedApiRoute.authLogin.rawValue, body: body)
      guard status == 200 else {
        throw await mapAndRecordSignInFailure(statusCode: status, data: data)
      }
      guard let decoded = try? decoder.decode(Components.Schemas.ClientAuthOutcome.self, from: data)
      else {
        throw .rejected
      }
      let session = decoded.toStoredSession(signInMethod: .email, accountIdentifier: email)
      do {
        try await sessionStore.saveSession(session)
      } catch {
        throw .rejected
      }
      let summary = session.summary
      broadcast(.signedIn(summary))
      return summary
    }
  }
#endif
