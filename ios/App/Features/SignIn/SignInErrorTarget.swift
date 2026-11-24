import Foundation
import SharedKit

/// Where an error message is drawn: directly under the control that failed.
enum SignInErrorTarget: Equatable {
  case email, code, apple
}
