import Foundation
import SharedKit

/// How a cloud synthesis was requested; only new launches can hit the gate (PRD 11.3).
enum LaunchSource: Equatable {
  case queueCard, nextPrevious, bookmarkJump
  /// Pasting a link or sharing only enqueues the post and never starts playback.
  case enqueueOnly
}
