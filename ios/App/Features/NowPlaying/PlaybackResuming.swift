import Combine
import Foundation
import SharedKit

/// Playback controls the core protocol does not carry; PlaybackEngine already implements them.
protocol PlaybackResuming: Sendable {
  func resumePlayback() async
  func setPlaybackRate(_ rate: Double) async
}
