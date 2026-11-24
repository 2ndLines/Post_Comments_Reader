import Combine
import Foundation
import SharedKit

/// Foreground prefetch sizes come from runtime configuration, never from constants in this layer.
struct PrefetchParameters: Equatable {
  let prefetchPostCount: Int
  let commentLimitPerPost: Int
}
