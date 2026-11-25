import Combine
import Foundation
import SharedKit

/// Playback controls the core protocol does not carry; PlaybackEngine already implements them.
protocol PlaybackResuming: Sendable {
  func resumePlayback() async
  func setPlaybackRate(_ rate: Double) async
  /// The playback core decides what a tap means from its live transport state, never from a
  /// screen snapshot that may be half a second old.
  func togglePlayPause() async -> PlaybackToggleOutcome
  /// Whether the last start failed and a tap on play will start the post again.
  func playbackNeedsRetry() async -> Bool
}
