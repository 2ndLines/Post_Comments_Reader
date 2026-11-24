import Foundation
import SharedKit

struct SignInError: Equatable {
  let target: SignInErrorTarget
  let message: String
}
