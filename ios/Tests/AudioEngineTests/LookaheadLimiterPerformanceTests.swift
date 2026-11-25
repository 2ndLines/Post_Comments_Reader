import Foundation
import Testing

@testable import PostCommentsReader

/// The limiter's lookahead peak must match the original per-frame window scan exactly, while
/// running in linear time (decoding now happens during playback, on the mixer actor).
struct LookaheadLimiterPerformanceTests {
  private static func naivePeaks(_ samples: [Float], frames: Int, channels: Int, window: Int)
    -> [Double]
  {
    (0..<frames).map { frame in
      var peak = 0.0
      for lookIdx in frame..<min(frames, frame + window) {
        for channelIdx in 0..<channels {
          peak = max(peak, abs(Double(samples[lookIdx * channels + channelIdx])))
        }
      }
      return peak
    }
  }

  @Test(arguments: [(1, 1), (1, 7), (2, 240), (1, 5_000)])
  func slidingPeaksMatchTheNaiveScan(channels: Int, window: Int) {
    var generator = SystemRandomNumberGenerator()
    let frames = 6_000
    let samples = (0..<(frames * channels)).map { _ in
      Float.random(in: -1.2...1.2, using: &generator)
    }
    let fast = LookaheadPeakLimiter.slidingWindowPeaks(
      samples, frames: frames, channels: channels, windowFrames: window)
    #expect(fast == Self.naivePeaks(samples, frames: frames, channels: channels, window: window))
  }

  @Test
  func tenSecondsOfSpeechIsLimitedQuickly() {
    let sampleRateHz = 48_000
    let samples = (0..<(sampleRateHz * 10)).map { Float(sin(Double($0) * 0.01)) * 1.1 }
    let buffer = PcmAudioBuffer(samples: samples, sampleRateHz: sampleRateHz, channelCount: 1)
    let started = Date()
    let limited = LookaheadPeakLimiter().process(buffer: buffer)
    let elapsedSec = Date().timeIntervalSince(started)
    #expect(limited.frameCount == buffer.frameCount)
    // The quadratic scan needed tens of seconds here in Debug; linear time is far below this.
    #expect(elapsedSec < 3.0)
  }
}
