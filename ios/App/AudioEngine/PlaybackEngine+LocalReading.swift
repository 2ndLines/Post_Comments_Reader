import Foundation
import SharedKit

/// Local route: the cloud ran out of quota, is unreachable, or the device is offline. Local lines
/// are queued on the same speech track as cloud audio and rendered by the same pump, so pause,
/// seek, interruptions, loudness and the audio session behave exactly as in cloud playback; only
/// the executors differ (on-device translation and speech synthesis).
extension PlaybackEngine {
  /// Silence before each local line (the cloud sends `pause_before_ms` per utterance).
  static let localLinePauseMs = 250

  /// Contract name (`PlaybackControlling`): starts a local reading of `postId`.
  public func startOfflineReading(postId: String) async throws {
    let generation = await beginSession(postId: postId, intent: .playing)
    if let post = try? await resolveLocalOrRemotePost(postId: postId) {
      try? await postStore.savePost(post, nowEpochMs: await clock.nowEpochMs())
      guard generation == activeGeneration else { return }
      timeline.resetForPost(post)
    }
    try await runLocalQueueReading(
      startingPostId: postId, reason: .midPostQuotaExhaustedHandover, generation: generation)
  }

  /// Reads the first locally readable post of the queue on a fresh track.
  func runLocalQueueReading(
    startingPostId: String, reason: OfflineFallbackReason, generation: UInt64
  ) async throws {
    guard generation == activeGeneration else { return }
    clearRenderQueue()
    await mixer.stopRendering()
    session.mode = .local(reason: reason)
    session.phase = .streaming
    let plan: LocalReadingPlan
    do {
      plan = try await localReading.planQueueReading(
        startingPostId: startingPostId, candidatePostIds: candidateLocalPostIds,
        languagePrefs: languagePrefs, reason: reason)
    } catch is CancellationError {
      return
    }
    guard generation == activeGeneration else { return }
    timeline.skippedPostIds = plan.skippedPostIds
    if let activeId = plan.activePostId {
      session.postId = activeId
      if let post = try? await postStore.loadPost(postId: activeId) {
        guard generation == activeGeneration else { return }
        timeline.resetForPost(post)
      }
      timeline.activePostId = activeId
    }
    enqueueLocalLines(plan.lines)
    session.phase = .finished  // nothing more will be added to this track
    await mixer.setPlaybackRate(playbackRate)
    await pumpRendering(generation: generation)
    await publishNowPlayingMetadata()
  }

  /// The cloud quota ran out mid-post: the rest of the post is read locally, appended to the same
  /// track right after the cloud audio already delivered, so there is no stop-and-restart seam.
  func handleQuotaHandover(
    _ handover: QuotaExhaustedHandoverEvent, postId: String, generation: UInt64
  ) async throws {
    resetSlidingWindowForNewSession()
    timeline.remainingQuotaMs = handover.remainingQuotaMs
    timeline.remainingMc = handover.remainingMc
    let lines = try await localReading.planQuotaHandover(
      postId: postId,
      handoverUnits: handover.handoverUnits,
      targetLanguage: languagePrefs.targetLang,
      passthroughLanguages: languagePrefs.passthroughLangs,
      perPostOverride: languagePrefs.perPostOverride,
      sourceLangHint: timeline.activeSourceLang
    )
    guard generation == activeGeneration else { return }
    session.mode = .local(reason: .midPostQuotaExhaustedHandover)
    queueVerifiedAudio()  // cloud audio still waiting for a gap goes first; no more is coming
    enqueueLocalLines(lines)
    await pumpRendering(generation: generation)
    await publishNowPlayingMetadata()
  }

  /// Queues lines in order; the first carries the fallback cue in its lead-in, so the cue sounds
  /// exactly when local reading starts and obeys pause like speech.
  private func enqueueLocalLines(_ lines: [LocalSpeechLine]) {
    for (index, line) in lines.enumerated() {
      pendingRender.append(.localSpeech(line, cue: index == 0 ? .fallbackAlert : nil))
    }
    refreshPendingEstimate()
  }

  /// Synthesizes one queued line and puts it on the track.
  func renderLocal(_ line: LocalSpeechLine, cue: EarconCue?, generation: UInt64) async {
    let raw: PcmAudioBuffer
    do {
      raw = try await localReading.synthesize(line)
    } catch {
      // Cancelled (a new session started) or not synthesizable: skip the line, keep the track.
      return
    }
    guard generation == activeGeneration else { return }
    guard raw.frameCount > 0 else {
      if let cue { await mixer.renderStandaloneChapterCue(cue) }
      return
    }
    let span = await mixer.renderLocalSpeech(
      raw, utteranceId: line.unitId ?? "local", chapterId: timeline.activeChapterId,
      pauseBeforeMs: Self.localLinePauseMs, leadingCue: cue)
    timeline.recordLocalLine(unitId: line.unitId, span: span)
    renderedUtterances.append(RenderedUtteranceRecord(span: span, source: .local(line)))
    await publishNowPlayingMetadata()
  }
}
