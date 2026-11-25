import Foundation

/// Builds the lead-in that precedes an utterance: its pause, with a chapter cue mixed in.
enum LeadInComposer {
  /// Mixes `tone` into the start of `bed`, extending the bed when the tone is longer.
  static func overlay(_ tone: PcmAudioBuffer, onto bed: PcmAudioBuffer) -> PcmAudioBuffer {
    let bedMono = AudioPayloadDecoder.resampleToMono(bed, targetSampleRateHz: tone.sampleRateHz)
    let toneMono = AudioPayloadDecoder.resampleToMono(tone, targetSampleRateHz: tone.sampleRateHz)
    var samples = bedMono.samples
    if samples.count < toneMono.samples.count {
      samples += [Float](repeating: 0, count: toneMono.samples.count - samples.count)
    }
    for (index, value) in toneMono.samples.enumerated() {
      samples[index] = max(-1, min(1, samples[index] + value))
    }
    return PcmAudioBuffer(samples: samples, sampleRateHz: tone.sampleRateHz, channelCount: 1)
  }
}
