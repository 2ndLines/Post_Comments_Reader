import Foundation
import SharedKit

struct CloudStreamRequest: Sendable {
  let post: CanonicalPost
  let preferences: DirectorPreferences
  let startUnitId: String?
  let continuesSession: Bool
}

/// The cloud stream of a post session. A session may run several streams: the initial window,
/// low-water continuations after `window_paused` or pause-timeout abort, and jumps (`moveTrack`).
extension PlaybackEngine {
  func runCloudStream(
    post: CanonicalPost, preferences: DirectorPreferences, startUnitId: String?,
    continuesSession: Bool, generation: UInt64
  ) async throws {
    var nextStartUnitId = startUnitId
    var isContinuation = continuesSession
    while generation == activeGeneration {
      let completedNormally = try await runSingleCloudWindow(
        post: post, preferences: preferences, startUnitId: nextStartUnitId,
        continuesSession: isContinuation, generation: generation)
      guard completedNormally, generation == activeGeneration else { return }
      if slidingWindow.isAwaitingWindowContinuation {
        queueVerifiedAudio()
        await pumpRendering(generation: generation)
        guard await shouldContinueImmediatelyAfterWindowClose(generation: generation) else {
          return
        }
        slidingWindow.isAwaitingWindowContinuation = false
        slidingWindow.wasAbortedByPauseTimeout = false
        _ = await sseClient.advanceDemandRevision()
        nextStartUnitId = nil
        isContinuation = true
        continue
      }
      await finalizeCompletedCloudStream(generation: generation)
      return
    }
  }

  private func runSingleCloudWindow(
    post: CanonicalPost, preferences: DirectorPreferences, startUnitId: String?,
    continuesSession: Bool, generation: UInt64
  ) async throws -> Bool {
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
      clearStreamTaskIfMatching(task)
      return !task.isCancelled
    } catch let err as AudioEngineError {
      clearStreamTaskIfMatching(task)
      guard generation == activeGeneration, !task.isCancelled else { return false }
      try await handleStreamFailure(err, postId: post.postId, generation: generation)
      return false
    } catch is CancellationError {
      clearStreamTaskIfMatching(task)
      return false
    }
  }

  private func finalizeCompletedCloudStream(generation: UInt64) async {
    cancelPauseAbortTimer()
    slidingWindow.clearPendingContinuation()
    if generation == activeGeneration, session.phase == .streaming {
      session.phase = .finished
      queueVerifiedAudio()
      queueTrailingChapterCues()
      await pumpRendering(generation: generation)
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
      try Task.checkCancellation()
      guard generation == activeGeneration else { return }
      try await handleStreamEvent(
        item.event, postId: post.postId, epoch: epoch, generation: generation)
    }
    try Task.checkCancellation()
  }

  private func handleStreamEvent(
    _ event: SseStreamEvent, postId: String, epoch: UInt64, generation: UInt64
  ) async throws {
    switch event {
    case .sessionOpened(let opened):
      timeline.activeSourceLang = opened.detectedSourceLang
    case .sessionMeta(let meta):
      timeline.applySessionMeta(meta)
    case .chapterOpen(let chapter):
      arrivedChapterCues.append(chapter)
    case .utteranceReady(let utt):
      try await processVerifiedUtterance(utt, postId: postId, epoch: epoch, generation: generation)
    case .videoChapterDirective, .streamComplete:
      break
    default:
      try await handleControlOrTerminalEvent(
        event, postId: postId, generation: generation)
    }
  }

  private func handleControlOrTerminalEvent(
    _ event: SseStreamEvent, postId: String, generation: UInt64
  ) async throws {
    switch event {
    case .windowPaused(let paused):
      await handleWindowPaused(paused, generation: generation)
    case .meteringCheckpoint(let ckpt):
      timeline.applyCheckpoint(ckpt)
    case .quotaExhaustedHandover(let handover):
      try await handleQuotaHandover(handover, postId: postId, generation: generation)
    case .streamError(let err):
      throw mapStreamError(err)
    default:
      break
    }
  }

  private func mapStreamError(_ err: StreamErrorEvent) -> AudioEngineError {
    switch err.errorCode {
    case "QUOTA_EXHAUSTED_UPGRADE_REQUIRED":
      return .quotaExhaustedUpgradeRequired
    case "DAILY_FUP_EXCEEDED":
      return .dailyFupExceeded
    default:
      return .httpError(
        statusCode: 500,
        errorCode: err.errorCode,
        message: err.message,
        traceId: err.supportCode
      )
    }
  }

  private func processVerifiedUtterance(
    _ utt: UtteranceReadyEvent, postId: String, epoch: UInt64, generation: UInt64
  ) async throws {
    let verified = try await utteranceExecutor.verifyAndStash(utterance: utt, postId: postId)
    guard epoch == sessionEpoch else { return }
    await sseClient.acknowledgeUtterance(seq: utt.utteranceSeq)
    storeVerified(verified)
    guard generation == activeGeneration else { return }
    queueVerifiedAudio()
    await pumpRendering(generation: generation)
  }
}
