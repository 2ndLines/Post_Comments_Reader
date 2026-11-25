import Foundation

/// One contiguous piece of the speech track (a decoded utterance or its leading silence).
struct SpeechTrackSegment: Sendable, Equatable {
  let startFrame: Int
  let frameCount: Int
  let isSilence: Bool

  var endFrame: Int { startFrame + frameCount }
}

/// Pure frame bookkeeping for the speech track rendered by a player node.
///
/// The track is the concatenation of every buffer appended since the last reset. A player node only
/// reports the samples it has rendered since its last `play()` after a `stop()` (its "run"), so the
/// ledger maps node sample time back onto the track: `trackFrame = runOriginFrame + nodeSampleTime`.
/// A node that runs out of buffers keeps advancing its sample time while rendering silence, so the
/// mapped position is clamped to what was actually handed to the node, and the run is re-anchored
/// when new audio arrives after such a starvation gap.
struct SpeechTrackLedger: Sendable, Equatable {
  let sampleRateHz: Int
  private(set) var segments: [SpeechTrackSegment] = []
  private(set) var endFrame = 0
  /// Track frame that corresponds to node sample time 0 for the current run.
  private(set) var runOriginFrame = 0
  /// First track frame that has not yet been handed to the player node in the current run.
  private(set) var scheduledThroughFrame = 0
  /// Last position observed while the node was rendering; authoritative while it is not.
  private(set) var lastKnownFrame = 0

  init(sampleRateHz: Int) {
    self.sampleRateHz = max(1, sampleRateHz)
  }

  var positionMs: Int { milliseconds(fromFrames: lastKnownFrame) }
  var endMs: Int { milliseconds(fromFrames: endFrame) }
  var hasUnscheduledAudio: Bool { scheduledThroughFrame < endFrame }

  func milliseconds(fromFrames frames: Int) -> Int {
    Int((Double(frames) * 1000.0 / Double(sampleRateHz)).rounded())
  }

  func frames(fromMilliseconds durationMs: Int) -> Int {
    Int((Double(max(0, durationMs)) * Double(sampleRateHz) / 1000.0).rounded())
  }

  mutating func reset() {
    self = SpeechTrackLedger(sampleRateHz: sampleRateHz)
  }

  @discardableResult
  mutating func append(frameCount: Int, isSilence: Bool) -> SpeechTrackSegment {
    let segment = SpeechTrackSegment(
      startFrame: endFrame, frameCount: max(0, frameCount), isSilence: isSilence)
    segments.append(segment)
    endFrame = segment.endFrame
    return segment
  }

  /// Folds the node's rendered sample time into the track position.
  @discardableResult
  mutating func observe(nodeSampleTime: Int?) -> Int {
    guard let nodeSampleTime else { return lastKnownFrame }
    let mapped = runOriginFrame + max(0, nodeSampleTime)
    lastKnownFrame = min(max(mapped, runOriginFrame), scheduledThroughFrame)
    return lastKnownFrame
  }

  /// Whether the node has played everything it was given and is now rendering silence.
  func isStarved(nodeSampleTime: Int) -> Bool {
    runOriginFrame + nodeSampleTime >= scheduledThroughFrame
  }

  /// Re-anchors a starved run so the next scheduled buffer starts at the current position.
  mutating func reanchorStarvedRun(nodeSampleTime: Int) {
    guard isStarved(nodeSampleTime: nodeSampleTime) else { return }
    runOriginFrame = scheduledThroughFrame - max(0, nodeSampleTime)
    lastKnownFrame = scheduledThroughFrame
  }

  /// Starts a fresh node run (after `stop()` or an engine restart) at the given track frame.
  mutating func beginRun(atFrame frame: Int) {
    let clamped = min(max(0, frame), endFrame)
    runOriginFrame = clamped
    scheduledThroughFrame = clamped
    lastKnownFrame = clamped
  }

  /// The pieces still to hand to the node: segment index plus the frame offset inside it.
  func pendingPieces() -> [(segmentIndex: Int, offsetFrames: Int)] {
    segments.enumerated().compactMap { index, segment in
      guard segment.endFrame > scheduledThroughFrame, segment.frameCount > 0 else { return nil }
      return (index, max(0, scheduledThroughFrame - segment.startFrame))
    }
  }

  mutating func markAllScheduled() {
    scheduledThroughFrame = endFrame
  }
}
