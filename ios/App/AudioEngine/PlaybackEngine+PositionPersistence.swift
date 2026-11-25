import Foundation
import SharedKit

/// Local-only persistence of the active post ID and 1-based subtitle number.
/// Playback state (playing/paused) is never persisted and nothing is ever uploaded to cloud.
extension PlaybackEngine {
  func persistCurrentSubtitleIfChanged(explicitUnitId: String? = nil) async {
    guard let positionStore,
      let postId = timeline.activePostId,
      session.haltedUnitId == nil
    else { return }
    let resolvedUnitId: String? =
      if let explicitUnitId, !explicitUnitId.isEmpty {
        explicitUnitId
      } else if timeline.activeUnitId != "u_unknown" {
        timeline.activeUnitId
      } else {
        timeline.postUnitIds.first
      }
    let subtitleNumber = timeline.subtitleNumber(for: resolvedUnitId)
    let record = PlaybackPositionRecord(
      postId: postId,
      subtitleUnitId: resolvedUnitId,
      subtitleNumber: subtitleNumber
    )
    guard record != lastPersistedPlayback else { return }
    lastPersistedPlayback = record
    await positionStore.saveCurrentPlayback(record)
  }
}
