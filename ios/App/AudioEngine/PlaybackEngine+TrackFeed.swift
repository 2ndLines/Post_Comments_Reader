import Foundation
import SharedKit

/// Which verified utterance goes on the track next.
///
/// The track plays in seq (post) order from where it starts: the anchor unit after a jump, seq 1
/// otherwise. After a jump the server sends the tapped unit first, then the rest of the post, then
/// the part before the jump, so seqs arrive out of order; each one waits until the seq before it
/// is on the track. A missing seq is passed over only once it can no longer arrive.
struct TrackFeedCursor: Sendable, Equatable {
  /// The unit the track starts at; nil starts at the beginning of the post.
  var anchorUnitId: String?
  /// Last seq queued on the track; nil while the track is still empty.
  var lastQueuedSeq: Int?
  /// Seqs delivered by the current stream, in arrival order.
  private(set) var runDeliveries: [Int] = []

  init(anchorUnitId: String? = nil) {
    self.anchorUnitId = anchorUnitId
  }

  mutating func beginRun() { runDeliveries = [] }

  mutating func recordDelivery(_ seq: Int) { runDeliveries.append(seq) }

  /// The server sends each pass in ascending seq order, so a seq lying between two consecutive
  /// deliveries of this stream was passed over by the server and will not come in it.
  func wasPassedOver(_ seq: Int) -> Bool {
    zip(runDeliveries, runDeliveries.dropFirst()).contains { $0 < seq && seq < $1 }
  }
}

extension PlaybackEngine {
  /// Same cloud post, stream started and not failed or halted: a tap moves within the session.
  func canMoveTrack(withinPostId postId: String) -> Bool {
    session.postId == postId && timeline.activePostId == postId && session.mode == .cloud
      && session.haltedUnitId == nil && (session.phase == .streaming || session.phase == .finished)
  }

  /// Rebuilds the track from `unitId`, keeping all verified audio of the session. When the
  /// server still has audio to send, the stream reconnects to the same session with `unitId`
  /// first; with everything already here, the move needs no network at all.
  func moveTrack(toUnitId unitId: String, preferences: DirectorPreferences) async throws {
    activeGeneration &+= 1
    let generation = activeGeneration
    resetSlidingWindowForNewSession()
    activeDirectorPreferences = preferences
    streamTask?.cancel()
    streamTask = nil
    arrivedChapterCues = []
    clearRenderQueue()
    await mixer.stopRendering()
    session.setListenerIntent(.playing)
    await mixer.resumeRendering()
    timeline.resetTrack()
    trackFeed = TrackFeedCursor(anchorUnitId: unitId)
    startTransportMonitor(generation: generation)
    await persistCurrentSubtitleIfChanged(explicitUnitId: unitId)
    let hasTargetAudio = verifiedBySeq.values.contains { $0.event.unitId == unitId }
    // The server may still hold the target or audio after it: ask, and wait for it meanwhile.
    let needsServer = session.phase == .streaming || !hasTargetAudio
    if needsServer { session.phase = .streaming }
    queueVerifiedAudio()
    await pumpRendering(generation: generation)
    await publishNowPlayingMetadata()
    guard needsServer else { return }
    guard let post = try? await resolveLocalOrRemotePost(postId: timeline.activePostId ?? ""),
      generation == activeGeneration
    else { return }
    _ = await sseClient.advanceDemandRevision()
    session.phase = .streaming
    try await runCloudStream(
      post: post, preferences: preferences, startUnitId: unitId, continuesSession: true,
      generation: generation)
  }

  func storeVerified(_ audio: VerifiedUtteranceAudio) {
    let seq = audio.event.utteranceSeq
    verifiedBySeq[seq] = audio
    trackFeed.recordDelivery(seq)
    if !arrivedChapterCues.isEmpty {
      chapterCuesBeforeSeq[seq] = arrivedChapterCues
      arrivedChapterCues = []
    }
  }

  func resetVerifiedAudio() {
    verifiedBySeq = [:]
    chapterCuesBeforeSeq = [:]
    arrivedChapterCues = []
    trackFeed = TrackFeedCursor()
  }

  /// Moves every verified utterance that is next in seq order onto the render queue.
  func queueVerifiedAudio() {
    var queuedAny = false
    while let seq = nextSeqToQueue(), let audio = verifiedBySeq[seq] {
      pendingRender.append(contentsOf: (chapterCuesBeforeSeq[seq] ?? []).map { .chapterCue($0) })
      pendingRender.append(.utterance(audio))
      trackFeed.lastQueuedSeq = seq
      queuedAny = true
    }
    if queuedAny { refreshPendingEstimate() }
  }

  /// Chapter cues the stream ended on, with no utterance after them: they play on their own.
  func queueTrailingChapterCues() {
    pendingRender.append(contentsOf: arrivedChapterCues.map { .chapterCue($0) })
    arrivedChapterCues = []
  }

  private func nextSeqToQueue() -> Int? {
    let isStreamOpen = session.phase == .streaming && session.mode == .cloud
    guard let last = trackFeed.lastQueuedSeq else { return firstSeqOnTrack(isStreamOpen) }
    return nextInOrder(after: last, isStreamOpen: isStreamOpen)
  }

  private func nextInOrder(after last: Int, isStreamOpen: Bool) -> Int? {
    if verifiedBySeq[last + 1] != nil { return last + 1 }
    guard let candidate = verifiedBySeq.keys.filter({ $0 > last }).min() else { return nil }
    let isGapFinal = (last + 1..<candidate).allSatisfy(trackFeed.wasPassedOver)
    return !isStreamOpen || isGapFinal ? candidate : nil
  }

  private func firstSeqOnTrack(_ isStreamOpen: Bool) -> Int? {
    guard let anchor = trackFeed.anchorUnitId else {
      return nextInOrder(after: 0, isStreamOpen: isStreamOpen)
    }
    let ofAnchor = verifiedBySeq.values.filter { $0.event.unitId == anchor }
    if let first = ofAnchor.map(\.event.utteranceSeq).min() { return first }
    // The anchor unit has no audio of its own (left out of the script): start at a later unit.
    guard !isStreamOpen, let anchorIdx = timeline.postUnitIds.firstIndex(of: anchor) else {
      return nil
    }
    let later = verifiedBySeq.values.filter { audio in
      guard let unitId = audio.event.unitId,
        let idx = timeline.postUnitIds.firstIndex(of: unitId)
      else { return false }
      return idx >= anchorIdx
    }
    return later.map(\.event.utteranceSeq).min()
  }
}
