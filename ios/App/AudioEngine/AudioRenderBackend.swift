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

  public init(positionMs: Int, scheduledEndMs: Int, isRendering: Bool, isSuspendedBySystem: Bool) {
    self.positionMs = positionMs
    self.scheduledEndMs = scheduledEndMs
    self.isRendering = isRendering
    self.isSuspendedBySystem = isSuspendedBySystem
  }

  public static let empty = RenderTransportSnapshot(
    positionMs: 0, scheduledEndMs: 0, isRendering: false, isSuspendedBySystem: false)

  public var hasDrained: Bool { scheduledEndMs > 0 && positionMs >= scheduledEndMs }
}

/// A single speech track plus an independent earcon lane. `pause` / `resume` express the listener's
/// intent and are sticky: appending audio never resumes a paused track.
public protocol AudioRenderBackend: Sendable {
  @discardableResult
  func scheduleSpeechBuffer(_ buffer: PcmAudioBuffer, utteranceId: String, chapterId: String) async
    -> RenderedTrackSpan
  func scheduleSilenceBuffer(_ buffer: PcmAudioBuffer) async
  func playEarcon(_ cue: EarconCue, buffer: PcmAudioBuffer) async
  func setPlaybackRate(_ rate: Double) async
  func pause() async
  func resume() async
  func stop() async
  func seek(toMilliseconds positionMs: Int) async
  func transportSnapshot() async -> RenderTransportSnapshot
}

/// Deterministic headless backend for unit tests: the playhead only moves when a test advances it,
/// and only while the track is actually rendering, mirroring the production semantics.
public actor InMemoryAudioRenderBackend: AudioRenderBackend {
  private static let ledgerSampleRateHz = 48_000
  private var speechEntries: [RenderedBufferEntry] = []
  private var silenceBuffers: [PcmAudioBuffer] = []
  private var earcons: [EarconCue] = []
  private var ledger = SpeechTrackLedger(
    sampleRateHz: InMemoryAudioRenderBackend.ledgerSampleRateHz)
  private(set) var isPaused = false
  private(set) var isStopped = false
  private(set) var isSuspendedBySystem = false
  private(set) var playbackRate = 1.0

  public init() {}

  @discardableResult
  public func scheduleSpeechBuffer(_ buffer: PcmAudioBuffer, utteranceId: String, chapterId: String)
    -> RenderedTrackSpan
  {
    isStopped = false
    speechEntries.append(
      RenderedBufferEntry(utteranceId: utteranceId, chapterId: chapterId, buffer: buffer)
    )
    let segment = ledger.append(frameCount: frames(of: buffer), isSilence: false)
    ledger.markAllScheduled()
    return RenderedTrackSpan(
      startMs: ledger.milliseconds(fromFrames: segment.startFrame),
      durationMs: ledger.milliseconds(fromFrames: segment.frameCount))
  }

  public func scheduleSilenceBuffer(_ buffer: PcmAudioBuffer) {
    silenceBuffers.append(buffer)
    ledger.append(frameCount: frames(of: buffer), isSilence: true)
    ledger.markAllScheduled()
  }

  public func playEarcon(_ cue: EarconCue, buffer: PcmAudioBuffer) {
    guard !isPaused, !isSuspendedBySystem else { return }
    earcons.append(cue)
  }

  public func setPlaybackRate(_ rate: Double) {
    playbackRate = rate
  }

  public func pause() {
    isPaused = true
  }

  public func resume() {
    isPaused = false
    isStopped = false
    isSuspendedBySystem = false
  }

  public func stop() {
    isStopped = true
    isPaused = false
    isSuspendedBySystem = false
    ledger.reset()
  }

  public func seek(toMilliseconds positionMs: Int) {
    ledger.beginRun(atFrame: ledger.frames(fromMilliseconds: positionMs))
    ledger.markAllScheduled()
  }

  public func transportSnapshot() -> RenderTransportSnapshot {
    RenderTransportSnapshot(
      positionMs: ledger.positionMs, scheduledEndMs: ledger.endMs,
      isRendering: isAudible && ledger.lastKnownFrame < ledger.endFrame,
      isSuspendedBySystem: isSuspendedBySystem)
  }

  /// Test hook: lets wall-clock time pass. Track time advances only while audio is audible.
  public func advancePlayheadForTesting(byMilliseconds elapsedMs: Int) {
    guard isAudible else { return }
    let target = ledger.lastKnownFrame + ledger.frames(fromMilliseconds: elapsedMs)
    ledger.observe(nodeSampleTime: target - ledger.runOriginFrame)
  }

  /// Test hook: the system takes the audio session away (phone call, headphones unplugged).
  public func simulateSystemSuspensionForTesting() {
    isSuspendedBySystem = true
  }

  private var isAudible: Bool { !isPaused && !isStopped && !isSuspendedBySystem }

  private func frames(of buffer: PcmAudioBuffer) -> Int {
    let seconds = Double(buffer.frameCount) / Double(max(1, buffer.sampleRateHz))
    return Int((seconds * Double(Self.ledgerSampleRateHz)).rounded())
  }

  public func scheduledSpeechBuffers() -> [RenderedBufferEntry] {
    speechEntries
  }

  public func scheduledSilenceBuffers() -> [PcmAudioBuffer] {
    silenceBuffers
  }

  public func playedEarcons() -> [EarconCue] {
    earcons
  }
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
