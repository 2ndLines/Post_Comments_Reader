import Foundation

/// Local route: system-synthesized speech joins the same track as cloud audio.
extension AudioMixerPipeline {
  /// Schedules one locally synthesized line. Cloud audio arrives mastered at -16 LUFS; system
  /// speech does not, so it is normalized to 48 kHz mono, levelled via single-pass -16 LUFS AGC,
  /// and clamped by the <= -1 dBTP lookahead limiter on the exact same `AVAudioEngine` track.
  public func renderLocalSpeech(
    _ raw: PcmAudioBuffer,
    utteranceId: String,
    chapterId: String,
    pauseBeforeMs: Int,
    leadingCue: EarconCue? = nil
  ) async -> RenderedTrackSpan {
    let speech = prepareLocalSpeech(raw)
    await scheduleLeadIn(pauseBeforeMs: pauseBeforeMs, cue: leadingCue)
    let span = await renderBackend.scheduleSpeechBuffer(
      speech, utteranceId: utteranceId, chapterId: chapterId)
    enqueuePreloadDuration(durationMs: span.durationMs)
    return span
  }

  /// Resamples to the unified 48 kHz mono render rate, then applies -16 LUFS AGC and -1 dBTP limiting.
  public func prepareLocalSpeech(_ raw: PcmAudioBuffer) -> PcmAudioBuffer {
    let normalized = AudioPayloadDecoder.resampleToMono(
      raw, targetSampleRateHz: AVAudioEngineRenderBackend.renderSampleRateHz)
    return processNativeTrackChunk(normalized)
  }
}
