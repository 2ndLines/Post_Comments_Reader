import SharedKit
import SwiftUI

/// The one sheet the home screen shows at a time.
enum HomeSheet: Identifiable, Equatable {
  case actions(PostCardModel)
  case gate(QuotaGateOptions)

  var id: String {
    switch self {
    case .actions(let card): return "actions-\(card.postId)"
    case .gate: return "quota-gate"
    }
  }
}
