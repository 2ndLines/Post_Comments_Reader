import Foundation
import SharedKit

struct StubPostPlayback: PostPlaybackStarting, QuotaReserving {
  func startPlayback(postId: String) async {}
  func reserveQuota(forPostId postId: String) async {}
}
