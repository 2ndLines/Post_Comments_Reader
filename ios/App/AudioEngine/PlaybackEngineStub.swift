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

  public func handleRemoteNextChapter() async {}

  public func handleRemotePreviousOrRewind(prevGuardSec: Double, rewindStepSec: Double) async {}

  public func addBookmarkAtCurrentPosition(nowEpochMs: Int64) async throws {}

  public func setLockScreenPrivacyEnabled(_ isEnabled: Bool) async {
    lockScreenPrivacy = isEnabled
  }
}
