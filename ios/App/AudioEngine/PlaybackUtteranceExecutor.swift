import Foundation
import SharedKit

/// An utterance whose text and audio hashes have both passed. Its bytes live in the encrypted audio
/// cache; only when caching failed are they kept inline. Decoding to PCM happens later, inside the
/// preload window, so resident memory does not grow with the length of the post.
struct VerifiedUtteranceAudio: Sendable {
  let event: UtteranceReadyEvent
  let usedHedgedSecondary: Bool
  let inlineAudio: Data?
}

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

  /// Downloads (or reads from cache) and verifies right away, so signed stream URLs are used while
  /// they are still valid; the verified bytes are parked in the encrypted cache.
  func verifyAndStash(utterance: UtteranceReadyEvent, postId: String) async throws
    -> VerifiedUtteranceAudio
  {
    _ = try await integrityGate.verifyUtteranceTextBeforeDecode(
      postId: postId, utterance: utterance)
    let nowMs = await clock.nowEpochMs()
    let (audioBytes, usedHedged) = try await fetchVerifiedAudio(
      utterance: utterance, postId: postId, nowMs: nowMs)
    var isCached = false
    if let audioCache {
      do {
        try await audioCache.storeVerifiedSegment(
          segmentId: utterance.utteranceId, postId: postId, data: audioBytes,
          audioSha256: utterance.audioDescriptor.audioSha256, nowEpochMs: nowMs)
        isCached = true
      } catch {
        isCached = false
      }
    }
    return VerifiedUtteranceAudio(
      event: utterance, usedHedgedSecondary: usedHedged, inlineAudio: isCached ? nil : audioBytes)
  }

  /// Decodes and schedules a verified utterance, with the chapter cue in its lead-in if it opens one.
  func render(_ verified: VerifiedUtteranceAudio, postId: String, leadingCue: EarconCue?)
    async throws -> RenderOutcome
  {
    let event = verified.event
    let span = try await mixer.renderVerifiedUtterance(
      audioData: try await verifiedBytes(verified, postId: postId),
      utteranceId: event.utteranceId,
      chapterId: event.chapterId,
      pauseBeforeMs: event.pauseBeforeMs,
      durationMs: event.audioDescriptor.durationMs,
      leadingCue: leadingCue
    )
    return RenderOutcome(usedHedgedSecondary: verified.usedHedgedSecondary, span: span)
  }

  /// Decodes a verified utterance again after its samples were released behind the playhead.
  func reloadSpeech(_ verified: VerifiedUtteranceAudio, postId: String) async throws
    -> PcmAudioBuffer
  {
    try await mixer.decodeVerifiedSpeech(try await verifiedBytes(verified, postId: postId))
  }

  private func verifiedBytes(_ verified: VerifiedUtteranceAudio, postId: String) async throws
    -> Data
  {
    if let inline = verified.inlineAudio { return inline }
    // Inline bytes were verified on arrival; cached bytes are re-verified (a miss means LRU eviction).
    return try await fetchVerifiedAudio(
      utterance: verified.event, postId: postId, nowMs: await clock.nowEpochMs()
    ).0
  }

  /// Cache hit or download, always followed by the byte-level audio_sha256 assertion before any
  /// caller may decode (ios/AGENTS.md: dual-hash hard assertion).
  private func fetchVerifiedAudio(
    utterance: UtteranceReadyEvent, postId: String, nowMs: Int64
  ) async throws -> (Data, Bool) {
    let expectedSha = utterance.audioDescriptor.audioSha256
    let bytes: Data
    let usedHedged: Bool
    if let cached = try await audioCache?.loadVerifiedSegment(
      segmentId: utterance.utteranceId, postId: postId, expectedSha256: expectedSha,
      nowEpochMs: nowMs)
    {
      (bytes, usedHedged) = (cached, false)
    } else {
      let fetched = try await mixer.fetchAudioWithHedgedBackup(
        primaryUrl: utterance.audioDescriptor.streamUrl,
        hedgedBackupUrl: nil,
        expectedAudioSha256: expectedSha
      )
      (bytes, usedHedged) = (fetched.data, fetched.usedHedgedSecondary)
    }
    try await integrityGate.verifyAudioPayload(
      postId: postId,
      unitOrUtteranceId: utterance.unitId ?? utterance.utteranceId,
      audioData: bytes,
      expectedAudioSha256: expectedSha
    )
    return (bytes, usedHedged)
  }
}
