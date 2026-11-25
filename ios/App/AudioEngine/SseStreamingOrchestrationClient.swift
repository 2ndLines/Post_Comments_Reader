import Foundation
import SharedKit

public struct OrchestrationStreamItem: Sendable, Equatable {
  public let event: SseStreamEvent
  public let transcriptCard: TranscriptCardEntry?
}

/// Incremental SSE client for /v2/streams/orchestrate with 500ms tuning earcon hook,
/// lossless resume_cursor reconnection, and local-only SAME_LANG_VERBATIM text binding.
public actor SseStreamingOrchestrationClient {
  private let router: RegionalEndpointRouter
  private let signer: RequestHmacSigner
  private let transport: any StreamingHttpTransport
  private let postStore: any EncryptedPostStoring
  private let clock: any AudioClock
  private let config: AudioRuntimeConfig
  private let regionProvider: (@Sendable () async -> RegionCode)?

  private var ephemeralTaskId: String?
  private var lastAckUtteranceSeq = 0
  /// Highest seq already handed to the consumer. A resume replays everything after the last
  /// *ack*, which can trail what was yielded, so replays are deduplicated against this instead.
  private var lastYieldedUtteranceSeq = 0
  private var cards: [TranscriptCardEntry] = []
  private var sawFirstAudio = false

  public init(
    router: RegionalEndpointRouter,
    signer: RequestHmacSigner,
    transport: any StreamingHttpTransport,
    postStore: any EncryptedPostStoring,
    clock: any AudioClock = SystemAudioClock(),
    config: AudioRuntimeConfig = AudioRuntimeConfig(),
    regionProvider: (@Sendable () async -> RegionCode)? = nil
  ) {
    self.router = router
    self.signer = signer
    self.transport = transport
    self.postStore = postStore
    self.clock = clock
    self.config = config
    self.regionProvider = regionProvider
  }

  public func acknowledgeUtterance(seq: Int) {
    if seq > lastAckUtteranceSeq {
      lastAckUtteranceSeq = seq
    }
  }

  public func transcriptCards() -> [TranscriptCardEntry] {
    cards
  }

  public func resetSession() {
    ephemeralTaskId = nil
    lastAckUtteranceSeq = 0
    lastYieldedUtteranceSeq = 0
    cards = []
    sawFirstAudio = false
  }

  public nonisolated func streamOrchestration(
    post: CanonicalPost,
    languagePrefs: LanguagePreferences,
    directorPrefs: DirectorPreferences,
    tokenRegion: RegionCode? = nil,
    startUnitId: String? = nil,
    onTuningWaitEarconRequired: (@Sendable () async -> Void)? = nil
  ) -> AsyncThrowingStream<OrchestrationStreamItem, Error> {
    let params = StreamRequestParameters(
      post: post,
      languagePrefs: languagePrefs,
      directorPrefs: directorPrefs,
      tokenRegion: tokenRegion,
      startUnitId: startUnitId
    )
    return AsyncThrowingStream { continuation in
      let task = Task {
        do {
          try await self.runStreamingLoop(
            params: params,
            onTuningWait: onTuningWaitEarconRequired,
            continuation: continuation
          )
          continuation.finish()
        } catch {
          continuation.finish(throwing: error)
        }
      }
      continuation.onTermination = { _ in task.cancel() }
    }
  }

  private func runStreamingLoop(
    params: StreamRequestParameters,
    onTuningWait: (@Sendable () async -> Void)?,
    continuation: AsyncThrowingStream<OrchestrationStreamItem, Error>.Continuation
  ) async throws {
    resetSession()
    let tuningTask = startTuningEarconTimer(callback: onTuningWait)
    defer { tuningTask?.cancel() }

    var attempts = 0
    while true {
      do {
        try await executeSingleAttempt(
          params: params,
          tuningTask: tuningTask,
          continuation: continuation
        )
        return
      } catch let error where isRetryableDrop(error) && attempts < config.maxReconnectAttempts {
        attempts += 1
      }
    }
  }

  private func executeSingleAttempt(
    params: StreamRequestParameters,
    tuningTask: Task<Void, Never>?,
    continuation: AsyncThrowingStream<OrchestrationStreamItem, Error>.Continuation
  ) async throws {
    let url = try router.orchestrateURL(tokenRegion: params.tokenRegion)
    let body = try encodeSignedBody(params: params)
    let headers = await signHeaders(body: body)

    var parser = SseFrameParser()
    for try await chunk in await transport.openSseStream(url: url, headers: headers, body: body) {
      for event in try parser.feed(chunk) {
        try await emitParsedEvent(
          event,
          postId: params.post.postId,
          tuningTask: tuningTask,
          continuation: continuation
        )
      }
    }
    for event in try parser.flushTrailing() {
      try await emitParsedEvent(
        event,
        postId: params.post.postId,
        tuningTask: tuningTask,
        continuation: continuation
      )
    }
  }

  private func encodeSignedBody(params: StreamRequestParameters) throws -> Data {
    let cursor =
      ephemeralTaskId != nil
      ? ResumeCursorWire(ephemeralTaskId: ephemeralTaskId, lastAckUtteranceSeq: lastAckUtteranceSeq)
      : nil
    let payload = OrchestrateRequestWire(
      post: params.post,
      languagePrefs: params.languagePrefs,
      directorPrefs: params.directorPrefs,
      resumeCursor: cursor,
      startUnitId: cursor == nil ? params.startUnitId : nil
    )
    return try JSONEncoder().encode(payload)
  }

  private func signHeaders(body: Data) async -> [String: String] {
    let nowMs = await clock.nowEpochMs()
    let effectiveRegion: RegionCode =
      if let regionProvider { await regionProvider() } else { router.homeRegion }
    return await signer.signRequestAsync(
      method: "POST",
      path: "/v2/streams/orchestrate",
      region: effectiveRegion,
      nowEpochMs: nowMs,
      body: body
    )
  }

  private func emitParsedEvent(
    _ event: SseStreamEvent,
    postId: String,
    tuningTask: Task<Void, Never>?,
    continuation: AsyncThrowingStream<OrchestrationStreamItem, Error>.Continuation
  ) async throws {
    if case .sessionMeta(let meta) = event {
      ephemeralTaskId = meta.ephemeralTaskId
    }
    var card: TranscriptCardEntry?
    if case .utteranceReady(let utt) = event {
      if utt.utteranceSeq <= lastYieldedUtteranceSeq { return }
      if !sawFirstAudio {
        sawFirstAudio = true
        tuningTask?.cancel()
      }
      let built = try await TranscriptCardBuilder.build(
        utterance: utt, postId: postId, postStore: postStore)
      cards.append(built)
      card = built
    }
    if case .utteranceReady(let utt) = event { lastYieldedUtteranceSeq = utt.utteranceSeq }
    continuation.yield(OrchestrationStreamItem(event: event, transcriptCard: card))
  }

  private func startTuningEarconTimer(callback: (@Sendable () async -> Void)?)
    -> Task<Void, Never>?
  {
    guard let callback else { return nil }
    let thresholdMs = config.tuningWaitEarconThresholdMs
    let activeClock = clock
    return Task {
      do {
        try await activeClock.sleepMs(thresholdMs)
        if !Task.isCancelled {
          await callback()
        }
      } catch {
        // Cancelled before threshold
      }
    }
  }

  private func isRetryableDrop(_ error: Error) -> Bool {
    if let engineErr = error as? AudioEngineError {
      return engineErr == .streamInterrupted
    }
    return false
  }
}
