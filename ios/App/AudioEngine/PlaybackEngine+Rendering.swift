import Foundation
import SharedKit

/// Verified-but-not-yet-decoded stream items, in stream order.
enum PendingRenderItem: Sendable {
  case chapterCue(ChapterOpenEvent)
  case utterance(VerifiedUtteranceAudio)
  /// A line for the local route; synthesized only when it enters the preload window.
  case localSpeech(LocalSpeechLine, cue: EarconCue?)
}

/// Where a line on the track came from, so its samples can be produced again.
enum RenderedSpeechSource: Sendable {
  case cloud(VerifiedUtteranceAudio)
  case local(LocalSpeechLine)
}

/// An utterance already on the speech track, kept so its samples can be produced again after the
/// backend released them behind the playhead.
struct RenderedUtteranceRecord: Sendable {
  let span: RenderedTrackSpan
  let source: RenderedSpeechSource
}

/// Render pump: keeps decoded PCM to the preload window ahead of the playhead (SDD §6.3 10 s
/// sliding preload) and restores released speech before the playhead reaches it. Downloads and
/// hash checks still happen on arrival; only decoding is deferred.
extension PlaybackEngine {
  func enqueueForRendering(_ item: PendingRenderItem, generation: UInt64) async {
    pendingRender.append(item)
    refreshPendingEstimate()
    await pumpRendering(generation: generation)
  }

  /// Decodes pending items while less than the preload window is scheduled ahead, or until
  /// `coveringMs` is on the track (a seek into audio that has not been decoded yet).
  func pumpRendering(generation: UInt64, coveringMs: Int? = nil) async {
    // One pump per session. A pump of an older session may still be unwinding from an await; it
    // exits on the generation check and must not block the new session's pump.
    guard pumpingGeneration != generation, session.haltedUnitId == nil else { return }
    pumpingGeneration = generation
    defer { if pumpingGeneration == generation { pumpingGeneration = nil } }
    while generation == activeGeneration {
      let snapshot = await mixer.transportSnapshot()
      if await restoreReleasedSpeech(near: snapshot.positionMs, generation: generation) { continue }
      let aheadMs = snapshot.scheduledEndMs - snapshot.positionMs
      let requiredCoverMs = [coveringMs, pendingResumeTargetMs].compactMap { $0 }.max()
      let mustCover = requiredCoverMs.map { snapshot.scheduledEndMs <= $0 } ?? false
      guard aheadMs < mixer.preloadWindowMs || mustCover else { break }
      guard await renderNextPending(trackEndMs: snapshot.scheduledEndMs, generation: generation)
      else { break }
    }
    await applyPendingResumeIfReady(generation: generation)
  }

  /// Renders the next pending item. A chapter cue waits for its first utterance so the cue lands in
  /// that utterance's lead-in, i.e. exactly when the chapter starts playing.
  private func renderNextPending(trackEndMs: Int, generation: UInt64) async -> Bool {
    guard let first = pendingRender.first else { return false }
    switch first {
    case .utterance(let audio):
      pendingRender.removeFirst()
      await render(audio, cue: nil, generation: generation)
    case .localSpeech(let line, let cue):
      pendingRender.removeFirst()
      await renderLocal(line, cue: cue, generation: generation)
    case .chapterCue(let chapter):
      if pendingRender.count >= 2, case .utterance(let audio) = pendingRender[1] {
        pendingRender.removeFirst(2)
        let isNew = timeline.recordChapterOpen(chapter, trackEndMs: trackEndMs)
        await render(
          audio, cue: isNew ? chapter.earconCue.localEarcon : nil, generation: generation)
      } else if session.phase != .streaming {
        pendingRender.removeFirst()
        if timeline.recordChapterOpen(chapter, trackEndMs: trackEndMs) {
          await mixer.renderStandaloneChapterCue(chapter.earconCue.localEarcon)
        }
      } else {
        return false  // its first utterance has not arrived yet
      }
    }
    refreshPendingEstimate()
    return true
  }

  private func render(_ audio: VerifiedUtteranceAudio, cue: EarconCue?, generation: UInt64) async {
    guard let postId = timeline.activePostId else { return }
    do {
      let outcome = try await utteranceExecutor.render(audio, postId: postId, leadingCue: cue)
      guard generation == activeGeneration else { return }
      if outcome.usedHedgedSecondary { timeline.isUsingHedgedSecondary = true }
      timeline.recordUtterance(audio.event, span: outcome.span)
      renderedUtterances.append(RenderedUtteranceRecord(span: outcome.span, source: .cloud(audio)))
      await publishNowPlayingMetadata()
    } catch AudioEngineError.integrityViolation(_, let unitId) {
      guard generation == activeGeneration else { return }
      pendingRender.removeAll()
      await mixer.stopRendering()
      await mixer.releaseAudioSession()
      session.haltedUnitId = unitId
      await publishNowPlayingMetadata()
    } catch {
      // Undecodable or no longer fetchable: skip this utterance rather than stall the track.
    }
  }

  /// Restores released speech within the preload window from `positionMs`. Returns whether anything
  /// was restored (the caller loops until nothing is missing).
  @discardableResult
  func restoreReleasedSpeech(near positionMs: Int, generation: UInt64) async -> Bool {
    guard let postId = timeline.activePostId else { return false }
    let spans = await mixer.unloadedSpeechSpans(
      fromMs: positionMs, throughMs: positionMs + mixer.preloadWindowMs)
    var restoredAny = false
    for span in spans {
      guard let record = renderedUtterances.first(where: { $0.span.startMs == span.startMs }),
        let speech = await reproduceSpeech(record.source, postId: postId),
        generation == activeGeneration
      else { return restoredAny }
      await mixer.restoreSpeech(speech, atMilliseconds: span.startMs)
      restoredAny = true
    }
    return restoredAny
  }

  /// Cloud speech is decoded again from the encrypted cache (hash re-verified); local speech is
  /// synthesized again. The backend fits restored samples to the segment's original length.
  private func reproduceSpeech(_ source: RenderedSpeechSource, postId: String) async
    -> PcmAudioBuffer?
  {
    switch source {
    case .cloud(let audio):
      return try? await utteranceExecutor.reloadSpeech(audio, postId: postId)
    case .local(let line):
      guard let raw = try? await localReading.synthesize(line) else { return nil }
      return await mixer.prepareLocalSpeech(raw)
    }
  }

  /// Estimated track time still waiting in the queue (declared durations plus lead-ins).
  func refreshPendingEstimate() {
    timeline.pendingDurationEstimateMs = pendingRender.reduce(0) { total, item in
      guard case .utterance(let audio) = item else { return total }
      return total + max(0, audio.event.pauseBeforeMs)
        + max(0, audio.event.audioDescriptor.durationMs)
    }
  }

  /// Rendered timings plus estimates for queued utterances, so every transcript line has a target.
  func transcriptTimings() -> [UtteranceTimingEntry] {
    var cursorMs = timeline.scheduledEndMs
    let queued: [UtteranceTimingEntry] = pendingRender.compactMap { item in
      guard case .utterance(let audio) = item else { return nil }
      let startMs = cursorMs + max(0, audio.event.pauseBeforeMs)
      let durationMs = max(0, audio.event.audioDescriptor.durationMs)
      cursorMs = startMs + durationMs
      return UtteranceTimingEntry(
        utteranceSeq: audio.event.utteranceSeq, unitId: audio.event.unitId, startMs: startMs,
        durationMs: durationMs)
    }
    return timeline.utteranceTimings + queued
  }

  func clearRenderQueue() {
    pendingRender.removeAll()
    renderedUtterances.removeAll()
    refreshPendingEstimate()
  }
}
