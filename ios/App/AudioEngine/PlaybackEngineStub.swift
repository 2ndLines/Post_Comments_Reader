import Foundation
import SharedKit

/// Placeholder skeleton for WBS-B2 AudioEngine (owned by ios-audio worker).
public actor PlaybackEngineStub: PlaybackControlling {
  private var state: PlaybackSessionState = .idle
  private var lockScreenPrivacy = false

  public init() {}

  public func currentState() -> PlaybackSessionState {
    state
  }

  public func startPlayback(postId: String, preferences: DirectorPreferences) async throws {
    state = .buffering(postId: postId)
  }

  public func pausePlayback() async {
    if case .playingCloudPrimary(let postId, let chapterId, let elapsedMs) = state {
      state = .paused(postId: postId, chapterId: chapterId, elapsedMs: elapsedMs)
    }
  }

  public func resumePlayback() async {
    if case .paused(let postId, let chapterId, let elapsedMs) = state {
      state = .playingCloudPrimary(postId: postId, chapterId: chapterId, elapsedMs: elapsedMs)
    }
  }

  public func setPlaybackRate(_ rate: Double) async {}

  public func seek(toMilliseconds positionMs: Int) async {
    let clamped = max(0, positionMs)
    switch state {
    case .playingCloudPrimary(let postId, let chapterId, _):
      state = .playingCloudPrimary(postId: postId, chapterId: chapterId, elapsedMs: clamped)
    case .paused(let postId, let chapterId, _):
      state = .paused(postId: postId, chapterId: chapterId, elapsedMs: clamped)
    default:
      break
    }
  }

  public func handleRemoteNextChapter() async {}

  public func handleRemotePreviousOrRewind(prevGuardSec: Double, rewindStepSec: Double) async {}

  public func addBookmarkAtCurrentPosition(nowEpochMs: Int64) async throws {}

  public func setLockScreenPrivacyEnabled(_ isEnabled: Bool) async {
    lockScreenPrivacy = isEnabled
  }
}
