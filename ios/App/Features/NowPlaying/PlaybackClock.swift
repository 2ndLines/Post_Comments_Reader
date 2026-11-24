import Combine

/// The current playback position in milliseconds, kept apart from the rest of the player state.
@MainActor
final class PlaybackClock: ObservableObject {
  @Published var elapsedMs = 0
}
