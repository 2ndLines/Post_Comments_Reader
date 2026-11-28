import Foundation
import SharedKit

/// Development playback core: a tiny state machine so the screens are usable before the engine is wired.
actor StubPlaybackController: PlaybackControlling, PlaybackResuming, PlaybackSeeking {
  private var postId: String?
  private var elapsedBeforeMs = 0
  private var resumedAt: Date?
  private var rate = 1.0

  func currentState() async -> PlaybackSessionState {
    guard let postId else { return .idle }
    let elapsed = elapsedMs()
    if resumedAt == nil {
      return .paused(postId: postId, chapterId: "c1", elapsedMs: elapsed)
    }
    return .playingCloudPrimary(postId: postId, chapterId: "c1", elapsedMs: elapsed)
  }

  func startPlayback(postId: String, preferences: DirectorPreferences) async throws {
    self.postId = postId
    elapsedBeforeMs = 0
    resumedAt = Date()
  }

  func pausePlayback() async {
    guard resumedAt != nil else { return }
    elapsedBeforeMs = elapsedMs()
    resumedAt = nil
  }

  func resumePlayback() async {
    guard postId != nil, resumedAt == nil else { return }
    resumedAt = Date()
  }

  func playbackNeedsRetry() async -> Bool { false }

  func togglePlayPause() async -> PlaybackToggleOutcome {
    guard postId != nil else { return .ignored }
    if resumedAt != nil {
      await pausePlayback()
      return .paused
    }
    await resumePlayback()
    return .resumed
  }

  func seek(toMilliseconds position: Int) async {
    elapsedBeforeMs = max(0, position)
    if resumedAt != nil { resumedAt = Date() }
  }

  func setPlaybackRate(_ rate: Double) async {
    // Bank what has played at the old speed, then run the clock at the new one.
    elapsedBeforeMs = elapsedMs()
    if resumedAt != nil { resumedAt = Date() }
    self.rate = rate
  }
  func handleRemoteNextChapter() async { skip(by: 15_000) }
  func handleRemotePreviousChapter() async {
    elapsedBeforeMs = 0
    if resumedAt != nil { resumedAt = Date() }
  }
  func addBookmarkAtCurrentPosition(nowEpochMs: Int64) async throws {}
  func setLockScreenPrivacyEnabled(_ isEnabled: Bool) async {}

  private func elapsedMs() -> Int {
    let running = resumedAt.map { Int(Date().timeIntervalSince($0) * 1_000 * rate) } ?? 0
    return elapsedBeforeMs + running
  }

  private func skip(by deltaMs: Int) {
    let target = max(0, elapsedMs() + deltaMs)
    elapsedBeforeMs = target
    if resumedAt != nil { resumedAt = Date() }
  }
}
