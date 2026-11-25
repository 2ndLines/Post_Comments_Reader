import Foundation

/// Single-pass real-time Automatic Gain Control targeting -16.0 LUFS (SDD v2.6 Section 6.3).
public struct SinglePassAgcProcessor: Sendable {
  private let targetLufs: Double
  private let minGainLinear: Double
  private let maxGainLinear: Double
  private let noiseGatePower: Double

  public init(targetLoudnessLufs: Double = -16.0) {
    self.targetLufs = targetLoudnessLufs
    self.minGainLinear = pow(10.0, -24.0 / 20.0)
    self.maxGainLinear = pow(10.0, 24.0 / 20.0)
    self.noiseGatePower = pow(10.0, (-55.0 + 0.691) / 10.0)
  }

  public func process(buffer: PcmAudioBuffer) -> PcmAudioBuffer {
    let frames = buffer.frameCount
    guard frames > 0 else { return buffer }

    let alpha = exp(-1.0 / (0.10 * Double(buffer.sampleRateHz)))
    let targetPower = pow(10.0, (targetLufs + 0.691) / 10.0)

    var stage1 = Array(repeating: BiquadFilterState.kWeightStage1(), count: buffer.channelCount)
    var stage2 = Array(repeating: BiquadFilterState.kWeightStage2(), count: buffer.channelCount)
    var emaPower = targetPower
    var currentGain = 1.0
    var output = [Float](repeating: 0.0, count: buffer.samples.count)

    for frame in 0..<frames {
      var framePower = 0.0
      for channelIdx in 0..<buffer.channelCount {
        let sample = Double(buffer.samples[frame * buffer.channelCount + channelIdx])
        let weighted = stage2[channelIdx].process(stage1[channelIdx].process(sample))
        framePower += weighted * weighted
      }
      if framePower > noiseGatePower {
        emaPower = alpha * emaPower + (1.0 - alpha) * framePower
        let desiredGain = min(
          maxGainLinear, max(minGainLinear, sqrt(targetPower / max(1e-12, emaPower)))
        )
        currentGain = alpha * currentGain + (1.0 - alpha) * desiredGain
      }
      for channelIdx in 0..<buffer.channelCount {
        let idx = frame * buffer.channelCount + channelIdx
        output[idx] = Float(Double(buffer.samples[idx]) * currentGain)
      }
    }
    return PcmAudioBuffer(
      samples: output,
      sampleRateHz: buffer.sampleRateHz,
      channelCount: buffer.channelCount
    )
  }
}

/// Lookahead true-peak hard limiter clamping output strictly <= -1.0 dBTP (SDD v2.6 Section 6.3).
public struct LookaheadPeakLimiter: Sendable {
  private let ceilingLinear: Double

  public init(maxTruePeakDbtp: Double = -1.0) {
    self.ceilingLinear = pow(10.0, maxTruePeakDbtp / 20.0) * 0.998
  }

  public func process(buffer: PcmAudioBuffer) -> PcmAudioBuffer {
    let frames = buffer.frameCount
    let channels = buffer.channelCount
    guard frames > 0 else { return buffer }

    let lookaheadFrames = max(1, Int(0.005 * Double(buffer.sampleRateHz)))
    let releaseCoeff = exp(-1.0 / (0.04 * Double(buffer.sampleRateHz)))
    var frameGains = [Double](repeating: 1.0, count: frames)
    var runningGain = 1.0
    let windowPeaks = Self.slidingWindowPeaks(
      buffer.samples, frames: frames, channels: channels, windowFrames: lookaheadFrames)

    for frame in 0..<frames {
      let windowPeak = windowPeaks[frame]
      let targetGain = windowPeak > ceilingLinear ? (ceilingLinear / windowPeak) : 1.0
      runningGain =
        targetGain < runningGain
        ? targetGain : (releaseCoeff * runningGain + (1.0 - releaseCoeff) * targetGain)
      frameGains[frame] = min(1.0, runningGain)
    }

    var output = [Float](repeating: 0.0, count: buffer.samples.count)
    for frame in 0..<frames {
      let frameGain = frameGains[frame]
      for channelIdx in 0..<channels {
        let idx = frame * channels + channelIdx
        let limited = Double(buffer.samples[idx]) * frameGain
        let clamped = max(-ceilingLinear, min(ceilingLinear, limited))
        output[idx] = Float(clamped)
      }
    }
    return enforceTruePeakCeiling(
      PcmAudioBuffer(samples: output, sampleRateHz: buffer.sampleRateHz, channelCount: channels)
    )
  }

  /// Peak |sample| over `[frame, frame + windowFrames)` for every frame, in O(frames) using a
  /// monotonic deque (the naive scan was O(frames × window) and stalled decoding on the mixer actor).
  static func slidingWindowPeaks(
    _ samples: [Float], frames: Int, channels: Int, windowFrames: Int
  ) -> [Double] {
    var framePeaks = [Double](repeating: 0, count: frames)
    for frame in 0..<frames {
      var peak = 0.0
      for channelIdx in 0..<channels {
        peak = max(peak, abs(Double(samples[frame * channels + channelIdx])))
      }
      framePeaks[frame] = peak
    }
    var result = [Double](repeating: 0, count: frames)
    var deque = [Int]()  // frame indices with strictly decreasing peaks
    deque.reserveCapacity(windowFrames + 1)
    var head = 0
    var nextToAdd = 0
    for frame in 0..<frames {
      let windowEnd = min(frames, frame + windowFrames)
      while nextToAdd < windowEnd {
        while deque.count > head, let last = deque.last, framePeaks[last] <= framePeaks[nextToAdd] {
          deque.removeLast()
        }
        deque.append(nextToAdd)
        nextToAdd += 1
      }
      while head < deque.count, deque[head] < frame { head += 1 }
      result[frame] = head < deque.count ? framePeaks[deque[head]] : 0
      if head > 4_096 {  // keep the backing array small
        deque.removeFirst(head)
        head = 0
      }
    }
    return result
  }

  private func enforceTruePeakCeiling(_ buffer: PcmAudioBuffer) -> PcmAudioBuffer {
    let metrics = AudioLoudnessMeter.measure(buffer: buffer)
    let linearPeak = pow(10.0, metrics.truePeakDbtp / 20.0)
    guard linearPeak > ceilingLinear else { return buffer }
    let trim = Float(ceilingLinear / linearPeak)
    return PcmAudioBuffer(
      samples: buffer.samples.map { $0 * trim },
      sampleRateHz: buffer.sampleRateHz,
      channelCount: buffer.channelCount
    )
  }
}

public enum SilenceFrameGenerator {
  public static func generate(
    pauseBeforeMs: Int,
    maxSilenceMs: Int = 1200,
    sampleRateHz: Int = 48_000,
    channelCount: Int = 1
  ) -> PcmAudioBuffer {
    let clampedMs = min(maxSilenceMs, max(0, pauseBeforeMs))
    let frames = Int((Double(clampedMs) / 1000.0) * Double(sampleRateHz))
    let sampleCount = frames * max(1, channelCount)
    return PcmAudioBuffer(
      samples: [Float](repeating: 0.0, count: sampleCount),
      sampleRateHz: sampleRateHz,
      channelCount: channelCount
    )
  }
}
