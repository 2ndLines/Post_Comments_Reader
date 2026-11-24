import Foundation
import SharedKit

/// Reserves cloud synthesis quota. Sample posts are pre-generated and must never reach this.
protocol QuotaReserving: Sendable {
  func reserveQuota(forPostId postId: String) async
}
