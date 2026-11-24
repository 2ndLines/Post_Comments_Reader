import Foundation
import SharedKit

enum AppleSignInOutcome: Sendable {
  case granted(AppleSignInCredential)
  case cancelled
  case failed
}
