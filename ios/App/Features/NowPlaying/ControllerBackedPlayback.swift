import Foundation
import SharedKit

/// Coordinates non-blocking, cancellable playback starts using the user's active director preferences.
actor ControllerBackedPlayback: PostPlaybackStarting {
  private let controller: any PlaybackControlling
  private var activePreferences: DirectorPreferences
  private var activeTask: Task<Void, Never>?

  init(
    controller: any PlaybackControlling,
    initialPreferences: DirectorPreferences = DirectorPreferences()
  ) {
    self.controller = controller
    self.activePreferences = initialPreferences
  }

  func updatePreferences(_ preferences: DirectorPreferences) {
    activePreferences = preferences
  }

  func startPlayback(postId: String) async {
    await startPlayback(postId: postId, preferences: activePreferences)
  }

  func startPlayback(
    postId: String, preferences: DirectorPreferences, startUnitId: String? = nil
  ) async {
    activePreferences = preferences
    activeTask?.cancel()
    await controller.preparePlayback(postId: postId)
    let targetController = controller
    activeTask = Task {
      try? await targetController.startPlayback(
        postId: postId, preferences: preferences, startUnitId: startUnitId)
    }
  }
}
