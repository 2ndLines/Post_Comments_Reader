import Foundation

/// Local route: system-synthesized speech joins the same track as cloud audio.
extension AudioMixerPipeline {
  /// Schedules one locally synthesized line. Cloud audio arrives mastered at -16 LUFS; system
  /// speech does not, so it is levelled first and switching routes never jumps in loudness.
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

  /// Loudness levelling plus true-peak limiting for system-synthesized speech.
  public func prepareLocalSpeech(_ raw: PcmAudioBuffer) -> PcmAudioBuffer {
    processNativeTrackChunk(raw)
  }
}
