import Foundation
import SharedKit

/// Starts playback through the playback core; carries only the post id and closed-enum preferences.
struct ControllerBackedPlayback: PostPlaybackStarting {
  let controller: any PlaybackControlling
  func startPlayback(postId: String) async {
    try? await controller.startPlayback(postId: postId, preferences: DirectorPreferences())
  }
}
