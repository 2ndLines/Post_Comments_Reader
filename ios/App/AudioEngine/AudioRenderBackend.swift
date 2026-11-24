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

public protocol AudioRenderBackend: Sendable {
  func scheduleSpeechBuffer(_ buffer: PcmAudioBuffer, utteranceId: String, chapterId: String) async
  func scheduleSilenceBuffer(_ buffer: PcmAudioBuffer) async
  func playEarcon(_ cue: EarconCue, buffer: PcmAudioBuffer) async
  func setPlaybackRate(_ rate: Double) async
  func pause() async
  func resume() async
  func stop() async
}

extension AudioRenderBackend {
  public func setPlaybackRate(_ rate: Double) async {}
}

/// Deterministic headless audio render spy/backend for Simulator & unit testing.
public actor InMemoryAudioRenderBackend: AudioRenderBackend {
  private var speechEntries: [RenderedBufferEntry] = []
  private var silenceBuffers: [PcmAudioBuffer] = []
  private var earcons: [EarconCue] = []
  private(set) var isPaused = false
  private(set) var isStopped = false

  public init() {}

  public func scheduleSpeechBuffer(_ buffer: PcmAudioBuffer, utteranceId: String, chapterId: String)
  {
    isStopped = false
    speechEntries.append(
      RenderedBufferEntry(utteranceId: utteranceId, chapterId: chapterId, buffer: buffer)
    )
  }

  public func scheduleSilenceBuffer(_ buffer: PcmAudioBuffer) {
    silenceBuffers.append(buffer)
  }

  public func playEarcon(_ cue: EarconCue, buffer: PcmAudioBuffer) {
    earcons.append(cue)
  }

  public func pause() {
    isPaused = true
  }

  public func resume() {
    isPaused = false
    isStopped = false
  }

  public func stop() {
    isStopped = true
    isPaused = false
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

/// Production AVAudioEngine multi-track audio render backend.
public actor AVAudioEngineRenderBackend: AudioRenderBackend {
  private static let renderSampleRateHz = 48_000
  private let engine = AVAudioEngine()
  private let speechNode = AVAudioPlayerNode()
  private let timePitchNode = AVAudioUnitTimePitch()
  private let earconNode = AVAudioPlayerNode()
  private var isConfigured = false

  public init() {}

  public func scheduleSpeechBuffer(_ buffer: PcmAudioBuffer, utteranceId: String, chapterId: String)
  {
    configureIfNeeded()
    let normalized = AudioPayloadDecoder.resampleToMono(
      buffer, targetSampleRateHz: Self.renderSampleRateHz)
    guard let avBuffer = Self.makeAvBuffer(from: normalized) else { return }
    speechNode.scheduleBuffer(avBuffer)
    if !speechNode.isPlaying { speechNode.play() }
  }

  public func scheduleSilenceBuffer(_ buffer: PcmAudioBuffer) {
    configureIfNeeded()
    let normalized = AudioPayloadDecoder.resampleToMono(
      buffer, targetSampleRateHz: Self.renderSampleRateHz)
    guard let avBuffer = Self.makeAvBuffer(from: normalized) else { return }
    speechNode.scheduleBuffer(avBuffer)
    if !speechNode.isPlaying { speechNode.play() }
  }

  public func playEarcon(_ cue: EarconCue, buffer: PcmAudioBuffer) {
    configureIfNeeded()
    let normalized = AudioPayloadDecoder.resampleToMono(
      buffer, targetSampleRateHz: Self.renderSampleRateHz)
    guard let avBuffer = Self.makeAvBuffer(from: normalized) else { return }
    earconNode.scheduleBuffer(avBuffer)
    if !earconNode.isPlaying { earconNode.play() }
  }

  public func setPlaybackRate(_ rate: Double) {
    timePitchNode.rate = Float(min(3.0, max(0.5, rate)))
  }

  public func pause() {
    speechNode.pause()
  }

  public func resume() {
    if !engine.isRunning {
      try? engine.start()
    }
    speechNode.play()
  }

  public func stop() {
    speechNode.stop()
    earconNode.stop()
  }

  private func configureIfNeeded() {
    guard !isConfigured else { return }
    let session = AVAudioSession.sharedInstance()
    try? session.setCategory(.playback, mode: .spokenAudio, options: [.allowBluetoothA2DP])
    try? session.setActive(true)
    let format = AVAudioFormat(
      standardFormatWithSampleRate: Double(Self.renderSampleRateHz),
      channels: 1
    )
    engine.attach(speechNode)
    engine.attach(timePitchNode)
    engine.attach(earconNode)
    engine.connect(speechNode, to: timePitchNode, format: format)
    engine.connect(timePitchNode, to: engine.mainMixerNode, format: format)
    engine.connect(earconNode, to: engine.mainMixerNode, format: format)
    try? engine.start()
    isConfigured = true
  }

  private static func makeAvBuffer(from pcm: PcmAudioBuffer) -> AVAudioPCMBuffer? {
    guard
      let format = AVAudioFormat(
        standardFormatWithSampleRate: Double(pcm.sampleRateHz),
        channels: AVAudioChannelCount(pcm.channelCount)
      ),
      let avBuffer = AVAudioPCMBuffer(
        pcmFormat: format,
        frameCapacity: AVAudioFrameCount(pcm.frameCount)
      )
    else {
      return nil
    }
    avBuffer.frameLength = AVAudioFrameCount(pcm.frameCount)
    if let channelData = avBuffer.floatChannelData {
      for channelIdx in 0..<pcm.channelCount {
        for frame in 0..<pcm.frameCount {
          channelData[channelIdx][frame] = pcm.samples[frame * pcm.channelCount + channelIdx]
        }
      }
    }
    return avBuffer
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
