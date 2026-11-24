import Foundation

/// Seeks within the current post; the core playback protocol has no seek yet (see contract requests).
protocol PlaybackSeeking: Sendable {
  func seek(toMilliseconds position: Int) async
}
