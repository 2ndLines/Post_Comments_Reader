import Observation

/// The current playback position in milliseconds, kept apart from the rest of the player state.
@MainActor
@Observable
final class PlaybackClock {
  var elapsedMs = 0
}
