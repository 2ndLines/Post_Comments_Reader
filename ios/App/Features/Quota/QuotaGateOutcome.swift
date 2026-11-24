import Foundation
import SharedKit

enum QuotaGateOutcome: Equatable {
  case proceed
  case gate(QuotaGateOptions)
}
