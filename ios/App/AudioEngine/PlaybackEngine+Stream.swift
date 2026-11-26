import Foundation
import SharedKit

struct CloudStreamRequest: Sendable {
  let post: CanonicalPost
  let preferences: DirectorPreferences
  let startUnitId: String?
  let continuesSession: Bool
}

/// The cloud stream of a post session. A session may run several streams: the first one, and one
/// per jump that continues it (`moveTrack`). Each runs in `streamTask` so a jump can drop it
/// at once instead of waiting for its next event.
extension PlaybackEngine {
  func runCloudStream(
    post: CanonicalPost, preferences: DirectorPreferences, startUnitId: String?,
    continuesSession: Bool, generation: UInt64
  ) async throws {
    streamTask?.cancel()
    trackFeed.beginRun()
    let epoch = sessionEpoch
    let request = CloudStreamRequest(
      post: post, preferences: preferences, startUnitId: startUnitId,
      continuesSession: continuesSession)
    let task = Task {
      try await self.streamAndVerifyPost(request, epoch: epoch, generation: generation)
    }
    streamTask = task
    do {
      try await withTaskCancellationHandler {
        try await task.value
      } onCancel: {
        task.cancel()
      }
      if generation == activeGeneration, session.phase == .streaming {
        session.phase = .finished
        queueVerifiedAudio()  // the stream is closed: gaps it never filled are passed over
        queueTrailingChapterCues()
        await pumpRendering(generation: generation)  // flushes a trailing chapter cue
      }
    } catch let err as AudioEngineError {
      guard generation == activeGeneration else { return }
      try await handleStreamFailure(err, postId: post.postId, generation: generation)
    } catch is CancellationError {
      return
    }
  }

  private func streamAndVerifyPost(
    _ request: CloudStreamRequest, epoch: UInt64, generation: UInt64
  ) async throws {
    let post = request.post
    let activeMixer = mixer
    let stream = sseClient.streamOrchestration(
      post: post, languagePrefs: languagePrefs, directorPrefs: request.preferences,
      startUnitId: request.startUnitId, continuesSession: request.continuesSession,
      onTuningWaitEarconRequired: { await activeMixer.playEarcon(.tuningWait) }
    )
    for try await item in stream {
      guard generation == activeGeneration, !Task.isCancelled else { return }
      try await handleStreamEvent(
        item.event, postId: post.postId, epoch: epoch, generation: generation)
    }
  }

  private func handleStreamEvent(
    _ event: SseStreamEvent, postId: String, epoch: UInt64, generation: UInt64
  ) async throws {
    switch event {
    case .sessionMeta(let meta):
      timeline.applySessionMeta(meta)
    case .videoChapterDirective:
      break
    case .chapterOpen(let chapter):
      // The cue is rendered into the lead-in of the utterance that follows it.
      arrivedChapterCues.append(chapter)
    case .utteranceReady(let utt):
      let verified = try await utteranceExecutor.verifyAndStash(utterance: utt, postId: postId)
      // Kept even if a jump started meanwhile: the SSE client will not deliver this seq again.
      guard epoch == sessionEpoch else { return }
      await sseClient.acknowledgeUtterance(seq: utt.utteranceSeq)
      storeVerified(verified)
      guard generation == activeGeneration else { return }
      queueVerifiedAudio()
      await pumpRendering(generation: generation)
    case .meteringCheckpoint(let ckpt):
      timeline.applyCheckpoint(ckpt)
    case .quotaExhaustedHandover(let handover):
      try await handleQuotaHandover(handover, postId: postId, generation: generation)
    }
  }
}
