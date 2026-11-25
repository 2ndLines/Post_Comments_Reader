import Foundation
import SharedKit

/// What a play / pause tap resolved to. `restartRequired` means there is nothing left to resume
/// (the stream failed or a local reading finished): the caller owning director preferences must
/// start the post again.
public enum PlaybackToggleOutcome: Sendable, Equatable {
  case paused
  case resumed
  case restartRequired(postId: String)
  case ignored
}

enum PlaybackTransportIntent: Sendable, Equatable {
  case playing
  case paused
}

enum PlaybackStreamPhase: Sendable, Equatable {
  /// Prepared, no stream yet.
  case idle
  case streaming
  case finished
  case failed
}

enum PlaybackSourceMode: Sendable, Equatable {
  case cloud
  /// Local system speech is reading; `isReading` turns false once that reading has returned.
  case offline(reason: OfflineFallbackReason, isReading: Bool)
}

/// The engine's whole transport state in one value. `PlaybackSessionState` is never stored: it is
/// derived from this model plus the render backend's snapshot, so "playing", "paused" and the
/// position shown to the listener cannot disagree with what is audible.
struct PlaybackSessionModel: Sendable, Equatable {
  var postId: String?
  var intent: PlaybackTransportIntent = .playing
  var phase: PlaybackStreamPhase = .idle
  var mode: PlaybackSourceMode = .cloud
  var haltedUnitId: String?

  mutating func begin(postId: String, intent: PlaybackTransportIntent) {
    self = PlaybackSessionModel(postId: postId, intent: intent)
  }

  /// Folds system-side facts into intent: a suspended output or a fully played track is a pause.
  mutating func reconcile(with snapshot: RenderTransportSnapshot) {
    guard intent == .playing, haltedUnitId == nil, mode == .cloud else { return }
    if snapshot.isSuspendedBySystem {
      intent = .paused
      return
    }
    let hasNoMoreAudioComing = phase == .finished || phase == .failed
    if hasNoMoreAudioComing, !snapshot.isRendering,
      snapshot.hasDrained || snapshot.scheduledEndMs == 0
    {
      intent = .paused
    }
  }

  func resolvedState(snapshot: RenderTransportSnapshot, chapterId: String, isHedged: Bool)
    -> PlaybackSessionState
  {
    guard let postId else { return .idle }
    if let haltedUnitId { return .haltedIntegrityViolation(postId: postId, unitId: haltedUnitId) }
    if intent == .paused {
      return .paused(postId: postId, chapterId: chapterId, elapsedMs: snapshot.positionMs)
    }
    if case .offline(let reason, _) = mode {
      return .playingLocalOfflineFallback(postId: postId, reason: reason)
    }
    guard snapshot.isRendering else { return .buffering(postId: postId) }
    return isHedged
      ? .playingCloudHedgedSecondary(
        postId: postId, chapterId: chapterId, elapsedMs: snapshot.positionMs)
      : .playingCloudPrimary(postId: postId, chapterId: chapterId, elapsedMs: snapshot.positionMs)
  }

  /// Whether audio is reaching the listener, for the lock-screen rate.
  func isAudible(snapshot: RenderTransportSnapshot) -> Bool {
    guard postId != nil, haltedUnitId == nil, intent == .playing else { return false }
    if case .offline(_, let isReading) = mode { return isReading }
    return snapshot.isRendering
  }

  /// What resuming would mean right now.
  enum ResumeAction: Equatable {
    case none
    case continueTrack
    case replayFromStart
    case continueLocalReading
    case restartStream(postId: String)
  }

  func resumeAction(snapshot: RenderTransportSnapshot) -> ResumeAction {
    guard let postId, haltedUnitId == nil, intent == .paused else { return .none }
    switch mode {
    case .offline(_, let isReading):
      return isReading ? .continueLocalReading : .restartStream(postId: postId)
    case .cloud:
      let hasUnplayedAudio = snapshot.positionMs < snapshot.scheduledEndMs
      switch phase {
      case .finished:
        return hasUnplayedAudio ? .continueTrack : .replayFromStart
      case .failed:
        return hasUnplayedAudio ? .continueTrack : .restartStream(postId: postId)
      case .idle, .streaming:
        return .continueTrack
      }
    }
  }
}
