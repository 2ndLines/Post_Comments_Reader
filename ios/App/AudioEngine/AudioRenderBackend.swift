import AVFoundation
import Foundation
import SharedKit

public protocol AudioDataTransport: Sendable {
  func downloadAudio(url: URL) async throws -> Data
}

public actor URLSessionAudioDataTransport: AudioDataTransport {
  private let session: URLSession

  public init(evaluator: SpkiPinningEvaluator, region: RegionCode) {
    let config = URLSessionConfiguration.ephemeral
    config.tlsMinimumSupportedProtocolVersion = .TLSv13
    let delegate = SpkiPinnedSessionDelegate(evaluator: evaluator, region: region)
    self.session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
  }

  public func downloadAudio(url: URL) async throws -> Data {
    let (data, response) = try await session.data(from: url)
    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
      throw AudioEngineError.audioDownloadFailed(reason: "Non-2xx audio download response")
    }
    return data
  }
}

public struct RenderedBufferEntry: Sendable, Equatable {
  public let utteranceId: String
  public let chapterId: String
  public let buffer: PcmAudioBuffer
}

/// Where a scheduled utterance landed on the speech track, measured from the decoded audio itself.
public struct RenderedTrackSpan: Sendable, Equatable {
  public let startMs: Int
  public let durationMs: Int

  public init(startMs: Int, durationMs: Int) {
    self.startMs = startMs
    self.durationMs = durationMs
  }
}

/// The render backend's account of what is actually audible. It is the single source of truth for
/// playback position: nothing else in the engine may advance a clock of its own.
public struct RenderTransportSnapshot: Sendable, Equatable {
  /// Rendered position on the speech track (silence gaps included), independent of playback rate.
  public let positionMs: Int
  /// End of all audio handed to the backend so far.
  public let scheduledEndMs: Int
  /// Scheduled speech is being rendered right now (not paused, not suspended, not starved).
  public let isRendering: Bool
  /// The system took the output away (interruption, headphones unplugged, media reset).
  public let isSuspendedBySystem: Bool
  /// The interruption that suspended playback ended and the system says resuming is appropriate
  /// (`AVAudioSession.InterruptionOptions.shouldResume`), e.g. after a navigation prompt or a call.
  /// Route loss and media resets never set it: those wait for the listener.
  public let canResumeAfterInterruption: Bool

  public init(
    positionMs: Int, scheduledEndMs: Int, isRendering: Bool, isSuspendedBySystem: Bool,
    canResumeAfterInterruption: Bool = false
  ) {
    self.positionMs = positionMs
    self.scheduledEndMs = scheduledEndMs
    self.isRendering = isRendering
    self.isSuspendedBySystem = isSuspendedBySystem
    self.canResumeAfterInterruption = isSuspendedBySystem && canResumeAfterInterruption
  }

  public static let empty = RenderTransportSnapshot(
    positionMs: 0, scheduledEndMs: 0, isRendering: false, isSuspendedBySystem: false)

  public var hasDrained: Bool { scheduledEndMs > 0 && positionMs >= scheduledEndMs }
}

/// A single speech track plus an independent earcon lane. `pause` / `resume` express the listener's
/// intent and are sticky: appending audio never resumes a paused track.
///
/// Memory: samples of speech that fell `retainBehindMs` behind the playhead are released; the track
/// keeps its timing, and the owner restores the samples (`restoreSpeech`) before playing there again.
public protocol AudioRenderBackend: Sendable {
  @discardableResult
  func scheduleSpeechBuffer(_ buffer: PcmAudioBuffer, utteranceId: String, chapterId: String) async
    -> RenderedTrackSpan
  /// The pause before an utterance; a chapter's first utterance carries its cue mixed in, so the
  /// cue sounds exactly when the chapter starts and obeys pause and seek like speech.
  func scheduleLeadIn(_ buffer: PcmAudioBuffer, cue: EarconCue?) async
  func playEarcon(_ cue: EarconCue, buffer: PcmAudioBuffer) async
  func setPlaybackRate(_ rate: Double) async
  func pause() async
  func resume() async
  func stop() async
  func seek(toMilliseconds positionMs: Int) async
  func transportSnapshot() async -> RenderTransportSnapshot
  /// Speech whose samples were released, overlapping `[fromMs, throughMs)`.
  func unloadedSpeechSpans(fromMs: Int, throughMs: Int) async -> [RenderedTrackSpan]
  func restoreSpeech(_ buffer: PcmAudioBuffer, atMilliseconds startMs: Int) async
  /// Nothing more will play for now (the track ended, or the session was halted): stop output and
  /// hand the audio session back so an app we interrupted (music, another podcast) may resume.
  /// The next `resume()` reclaims it.
  func releaseAudioSession() async
}

public enum EarconSoundSynthesizer {
  public static func synthesize(_ cue: EarconCue, sampleRateHz: Int = 48_000) -> PcmAudioBuffer {
    let freqHz: Double
    let durationSec: Double
    switch cue {
    case .tuningWait:
      freqHz = 440.0
      durationSec = 0.12
    case .topicSwitch:
      freqHz = 587.33
      durationSec = 0.08
    case .bookmarkConfirm:
      freqHz = 880.0
      durationSec = 0.09
    case .fallbackAlert:
      freqHz = 392.0
      durationSec = 0.15
    }
    let frames = Int(Double(sampleRateHz) * durationSec)
    var samples: [Float] = []
    samples.reserveCapacity(frames)
    for idx in 0..<frames {
      let progress = Double(idx) / Double(max(1, frames))
      let env = sin(.pi * progress)
      let tone = 0.18 * env * sin(2.0 * .pi * freqHz * Double(idx) / Double(sampleRateHz))
      samples.append(Float(tone))
    }
    return PcmAudioBuffer(samples: samples, sampleRateHz: sampleRateHz, channelCount: 1)
  }
}
