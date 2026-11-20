import Foundation

public struct PcmAudioBuffer: Sendable, Equatable {
  public let samples: [Float]
  public let sampleRateHz: Int
  public let channelCount: Int

  public init(samples: [Float], sampleRateHz: Int, channelCount: Int) {
    self.samples = samples
    self.sampleRateHz = max(8_000, sampleRateHz)
    self.channelCount = max(1, channelCount)
  }

  public var frameCount: Int {
    channelCount > 0 ? samples.count / channelCount : 0
  }

  public var durationMs: Int {
    guard sampleRateHz > 0 else { return 0 }
    return Int((Double(frameCount) * 1000.0) / Double(sampleRateHz))
  }
}

public enum PcmAudioCodec {
  private static let magicBytes: [UInt8] = Array("PCRPCM01".utf8)

  public static func encodePcmFloat32(_ buffer: PcmAudioBuffer) -> Data {
    var data = Data(magicBytes)
    var rate = UInt32(buffer.sampleRateHz).littleEndian
    var channels = UInt32(buffer.channelCount).littleEndian
    withUnsafeBytes(of: &rate) { data.append(contentsOf: $0) }
    withUnsafeBytes(of: &channels) { data.append(contentsOf: $0) }
    for sample in buffer.samples {
      var bits = sample.bitPattern.littleEndian
      withUnsafeBytes(of: &bits) { data.append(contentsOf: $0) }
    }
    return data
  }

  public static func decodePcmFloat32(_ data: Data) throws -> PcmAudioBuffer {
    let headerSize = 16
    guard data.count >= headerSize, Array(data.prefix(8)) == magicBytes else {
      throw AudioEngineError.invalidAudioPayload
    }
    let rate = Int(readUInt32LE(data, offset: 8))
    let channels = Int(readUInt32LE(data, offset: 12))
    let payloadCount = data.count - headerSize
    guard channels > 0, rate >= 8_000, payloadCount % 4 == 0 else {
      throw AudioEngineError.invalidAudioPayload
    }
    let sampleCount = payloadCount / 4
    var samples: [Float] = []
    samples.reserveCapacity(sampleCount)
    for idx in 0..<sampleCount {
      let bits = readUInt32LE(data, offset: headerSize + idx * 4)
      samples.append(Float(bitPattern: bits))
    }
    return PcmAudioBuffer(samples: samples, sampleRateHz: rate, channelCount: channels)
  }

  private static func readUInt32LE(_ data: Data, offset: Int) -> UInt32 {
    let byte0 = UInt32(data[offset])
    let byte1 = UInt32(data[offset + 1]) << 8
    let byte2 = UInt32(data[offset + 2]) << 16
    let byte3 = UInt32(data[offset + 3]) << 24
    return byte0 | byte1 | byte2 | byte3
  }
}

public struct AudioSignalMetrics: Sendable, Equatable {
  public let integratedLufs: Double
  public let truePeakDbtp: Double
}

struct BiquadFilterState: Sendable {
  let coeffB0: Double
  let coeffB1: Double
  let coeffB2: Double
  let coeffA1: Double
  let coeffA2: Double
  var prevIn1 = 0.0
  var prevIn2 = 0.0
  var prevOut1 = 0.0
  var prevOut2 = 0.0

  mutating func process(_ inputSample: Double) -> Double {
    let outputSample =
      coeffB0 * inputSample + coeffB1 * prevIn1 + coeffB2 * prevIn2 - coeffA1 * prevOut1
      - coeffA2 * prevOut2
    prevIn2 = prevIn1
    prevIn1 = inputSample
    prevOut2 = prevOut1
    prevOut1 = outputSample
    return outputSample
  }

  static func kWeightStage1() -> BiquadFilterState {
    BiquadFilterState(
      coeffB0: 1.53512485958697,
      coeffB1: -2.69169618940638,
      coeffB2: 1.19839281085285,
      coeffA1: -1.69065929318241,
      coeffA2: 0.73248077421585
    )
  }

  static func kWeightStage2() -> BiquadFilterState {
    BiquadFilterState(
      coeffB0: 1.0,
      coeffB1: -2.0,
      coeffB2: 1.0,
      coeffA1: -1.99004745483398,
      coeffA2: 0.99007225036621
    )
  }
}

public enum AudioLoudnessMeter {
  public static func measure(buffer: PcmAudioBuffer) -> AudioSignalMetrics {
    let frames = buffer.frameCount
    guard frames > 0 else {
      return AudioSignalMetrics(integratedLufs: -120.0, truePeakDbtp: -120.0)
    }
    var sumChannelMeanSquares = 0.0
    var maxTruePeak = 0.0

    for channelIdx in 0..<buffer.channelCount {
      var stage1 = BiquadFilterState.kWeightStage1()
      var stage2 = BiquadFilterState.kWeightStage2()
      var sumSq = 0.0
      var channelSamples: [Double] = []
      channelSamples.reserveCapacity(frames)

      for frameIdx in 0..<frames {
        let sample = Double(buffer.samples[frameIdx * buffer.channelCount + channelIdx])
        channelSamples.append(sample)
        let weighted = stage2.process(stage1.process(sample))
        sumSq += weighted * weighted
      }
      sumChannelMeanSquares += sumSq / Double(frames)
      maxTruePeak = max(maxTruePeak, computeOversampledPeak(channelSamples))
    }

    let lufs =
      sumChannelMeanSquares > 1e-12
      ? (-0.691 + 10.0 * log10(sumChannelMeanSquares))
      : -120.0
    let dbtp = 20.0 * log10(max(1e-12, maxTruePeak))
    return AudioSignalMetrics(integratedLufs: lufs, truePeakDbtp: dbtp)
  }

  static func computeOversampledPeak(_ samples: [Double]) -> Double {
    var peak = 0.0
    for idx in 0..<samples.count {
      let sample0 = idx > 0 ? samples[idx - 1] : samples[idx]
      let sample1 = samples[idx]
      let sample2 = idx + 1 < samples.count ? samples[idx + 1] : sample1
      let sample3 = idx + 2 < samples.count ? samples[idx + 2] : sample2
      peak = max(peak, abs(sample1))
      for step in 1...3 {
        let fraction = Double(step) * 0.25
        let interpolated = catmullRom(
          sample0: sample0, sample1: sample1, sample2: sample2, sample3: sample3, fraction: fraction
        )
        peak = max(peak, abs(interpolated))
      }
    }
    return peak
  }

  private static func catmullRom(
    sample0: Double,
    sample1: Double,
    sample2: Double,
    sample3: Double,
    fraction: Double
  ) -> Double {
    let frac2 = fraction * fraction
    let frac3 = frac2 * fraction
    let term0 = 2.0 * sample1
    let term1 = (-sample0 + sample2) * fraction
    let term2 = (2.0 * sample0 - 5.0 * sample1 + 4.0 * sample2 - sample3) * frac2
    let term3 = (-sample0 + 3.0 * sample1 - 3.0 * sample2 + sample3) * frac3
    return 0.5 * (term0 + term1 + term2 + term3)
  }
}
