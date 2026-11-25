import Foundation
import SharedKit

/// Local-only playback position persistence and resume restoration.
/// Positions are persisted exclusively on-device via `PlaybackPositionPersisting` and never uploaded.
extension PlaybackEngine {
  static let positionPersistMinIntervalMs: Int64 = 3_000
  static let positionPersistMinDeltaMs = 2_000
  static let resumeThresholdMs = 1_000

  func prepareSavedResumeTarget(for postId: String, explicitStartUnitId: String?) async {
    pendingResumeTargetMs = nil
    lastPersistedPositionMs = nil
    lastPositionPersistEpochMs = 0
    guard explicitStartUnitId == nil,
      let saved = await positionStore?.loadPosition(postId: postId),
      saved.positionMs >= Self.resumeThresholdMs
    else { return }
    pendingResumeTargetMs = saved.positionMs
  }

  func applyPendingResumeIfReady(generation: UInt64) async {
    guard generation == activeGeneration,
      let targetMs = pendingResumeTargetMs,
      session.haltedUnitId == nil
    else { return }
    let snapshot = await mixer.transportSnapshot()
    let reachedTarget = snapshot.scheduledEndMs >= targetMs
    let trackFinalized = session.phase == .finished && snapshot.scheduledEndMs > 0
    guard reachedTarget || trackFinalized else { return }
    pendingResumeTargetMs = nil
    let clampedMs = min(targetMs, max(0, snapshot.scheduledEndMs - 500))
    guard clampedMs >= Self.resumeThresholdMs else { return }
    await restoreReleasedSpeech(near: clampedMs, generation: generation)
    await mixer.seekRendering(toMilliseconds: clampedMs)
    await refreshTransport()
    await publishNowPlayingMetadata()
  }

  func persistCurrentPlaybackPosition(force: Bool) async {
    guard let positionStore,
      let postId = timeline.activePostId,
      session.haltedUnitId == nil
    else { return }
    let positionMs = max(0, timeline.positionMs)
    guard positionMs >= Self.resumeThresholdMs else { return }
    let nowMs = await clock.nowEpochMs()
    if !force, let lastPos = lastPersistedPositionMs {
      let elapsedMs = nowMs - lastPositionPersistEpochMs
      let deltaMs = abs(positionMs - lastPos)
      guard elapsedMs >= Self.positionPersistMinIntervalMs,
        deltaMs >= Self.positionPersistMinDeltaMs
      else { return }
    }
    let durationMs = max(timeline.totalDurationMs, timeline.scheduledEndMs)
    let unitId = timeline.activeUnitId == "u_unknown" ? nil : timeline.activeUnitId
    let record = PlaybackPositionRecord(
      postId: postId,
      positionMs: positionMs,
      durationMs: durationMs,
      unitId: unitId,
      updatedAtEpochMs: nowMs
    )
    await positionStore.savePosition(record)
    lastPersistedPositionMs = positionMs
    lastPositionPersistEpochMs = nowMs
  }

  func clearCompletedPlaybackPosition(postId: String) async {
    lastPersistedPositionMs = nil
    lastPositionPersistEpochMs = 0
    await positionStore?.clearPosition(postId: postId)
  }
}
