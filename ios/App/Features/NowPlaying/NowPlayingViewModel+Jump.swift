import Foundation
import SharedKit

/// Tapping a block whose audio isn't synthesized yet restarts synthesis at that block.
extension NowPlayingViewModel {
  func jump(to line: TranscriptLine) async {
    guard let unitId = line.unitId, let postId = display.postId else { return }
    pendingJumpUnitId = unitId
    if let onJumpToUnit {
      await onJumpToUnit(postId, unitId, preferences)
    } else {
      let target = controller
      let prefs = preferences
      Task {
        try? await target.startPlayback(postId: postId, preferences: prefs, startUnitId: unitId)
      }
    }
    await refresh()
  }

  /// The tapped block is active while it waits; otherwise the ready line playing at `elapsedMs`.
  /// Lines are in post order while audio follows the script, so this takes the latest start.
  func activeLineId(atElapsedMs elapsedMs: Int) -> Int {
    if let pendingJumpUnitId {
      let pending = transcript.first { $0.unitId == pendingJumpUnitId }
      if let pending, !pending.isAudioReady { return pending.id }
      self.pendingJumpUnitId = nil
    }
    let playing = transcript.filter { $0.isAudioReady && $0.startMs <= elapsedMs }
      .max { $0.startMs < $1.startMs }
    return playing?.id ?? 0
  }

  /// True for the block that was tapped and is still waiting for its audio.
  func isAwaitingAudio(_ line: TranscriptLine) -> Bool {
    guard let pendingJumpUnitId, !line.isAudioReady else { return false }
    return line.unitId == pendingJumpUnitId
  }
}
