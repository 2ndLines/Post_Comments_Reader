import Foundation
import SharedKit

/// Starts playback of a post's script; carries only the post id, never edited text.
protocol PostPlaybackStarting: Sendable {
  func startPlayback(postId: String) async
}
