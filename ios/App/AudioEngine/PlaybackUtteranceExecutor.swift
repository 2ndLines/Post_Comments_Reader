import Foundation
import SharedKit

/// Coordinates dual SHA-256 verification, 100MB encrypted LRU lookup, and mixer rendering per utterance.
actor PlaybackUtteranceExecutor {
  private let integrityGate: IntegrityAssertionGate
  private let audioCache: EncryptedAudioCacheStore?
  private let mixer: AudioMixerPipeline
  private let clock: any AudioClock

  init(
    integrityGate: IntegrityAssertionGate,
    audioCache: EncryptedAudioCacheStore?,
    mixer: AudioMixerPipeline,
    clock: any AudioClock
  ) {
    self.integrityGate = integrityGate
    self.audioCache = audioCache
    self.mixer = mixer
    self.clock = clock
  }

  struct RenderOutcome: Sendable, Equatable {
    let usedHedgedSecondary: Bool
    let span: RenderedTrackSpan
  }

  func verifyFetchAndRender(
    utterance: UtteranceReadyEvent,
    postId: String
  ) async throws -> RenderOutcome {
    _ = try await integrityGate.verifyUtteranceTextBeforeDecode(
      postId: postId,
      utterance: utterance
    )
    let nowMs = await clock.nowEpochMs()
    let expectedSha = utterance.audioDescriptor.audioSha256
    let (audioBytes, usedHedged) = try await loadOrDownloadAudio(
      utterance: utterance,
      postId: postId,
      nowMs: nowMs
    )
    try await integrityGate.verifyAudioPayload(
      postId: postId,
      unitOrUtteranceId: utterance.unitId ?? utterance.utteranceId,
      audioData: audioBytes,
      expectedAudioSha256: expectedSha
    )
    try? await audioCache?.storeVerifiedSegment(
      segmentId: utterance.utteranceId,
      postId: postId,
      data: audioBytes,
      audioSha256: expectedSha,
      nowEpochMs: nowMs
    )
    let span = try await mixer.renderVerifiedUtterance(
      audioData: audioBytes,
      utteranceId: utterance.utteranceId,
      chapterId: utterance.chapterId,
      pauseBeforeMs: utterance.pauseBeforeMs,
      durationMs: utterance.audioDescriptor.durationMs
    )
    return RenderOutcome(usedHedgedSecondary: usedHedged, span: span)
  }

  private func loadOrDownloadAudio(
    utterance: UtteranceReadyEvent,
    postId: String,
    nowMs: Int64
  ) async throws -> (Data, Bool) {
    if let cached = try await audioCache?.loadVerifiedSegment(
      segmentId: utterance.utteranceId,
      postId: postId,
      expectedSha256: utterance.audioDescriptor.audioSha256,
      nowEpochMs: nowMs
    ) {
      return (cached, false)
    }
    let fetched = try await mixer.fetchAudioWithHedgedBackup(
      primaryUrl: utterance.audioDescriptor.streamUrl,
      hedgedBackupUrl: nil,
      expectedAudioSha256: utterance.audioDescriptor.audioSha256
    )
    return (fetched.data, fetched.usedHedgedSecondary)
  }
}
