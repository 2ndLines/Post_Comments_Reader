import AVFoundation
import Foundation

/// On-device text-to-speech executor (used when the cloud is unavailable or out of quota).
///
/// It only produces audio; it never plays it. The PCM goes through the same mixer and speech track
/// as cloud audio, so pause, seek, interruptions, loudness and the audio session behave the same.
/// Speech is rendered at its natural rate: the track's time-pitch unit applies the playback rate.
public protocol LocalSpeechSynthesizing: Sendable {
  /// Synthesizes `text` with the system voice for `languageCode`. Empty text yields an empty buffer.
  /// Throws `CancellationError` when `cancelSynthesis()` cut it short.
  func synthesize(text: String, languageCode: String) async throws -> PcmAudioBuffer
  func cancelSynthesis() async
}

/// On-device translation executor.
public protocol LocalTextTranslating: Sendable {
  func isLanguagePackAvailable(from sourceLang: String, to targetLang: String) async -> Bool
  func translate(text: String, from sourceLang: String, to targetLang: String) async throws
    -> String
}

/// Translator that never has a pack (tests, previews). Production uses `SystemLocalTextTranslator`.
/// Foreign posts are then skipped locally rather than read untranslated.
public struct SystemUnavailableLocalTranslator: LocalTextTranslating {
  public init() {}

  public func isLanguagePackAvailable(from sourceLang: String, to targetLang: String) async
    -> Bool
  {
    false
  }

  public func translate(text: String, from sourceLang: String, to targetLang: String) async throws
    -> String
  {
    throw AudioEngineError.offlineTranslationPackUnavailable(
      sourceLang: sourceLang,
      targetLang: targetLang
    )
  }
}

/// `AVSpeechSynthesizer.write(_:toBufferCallback:)` adapter. Observed on iOS 27 (simulator): mono
/// Float32 at 22.05 kHz, non-interleaved, ending with a zero-length buffer; empty text produces no
/// callback at all (so it is never submitted); an unknown language falls back to the default voice.
@MainActor
public final class SystemLocalSpeechSynthesizer: NSObject, LocalSpeechSynthesizing,
  AVSpeechSynthesizerDelegate
{
  private static let fallbackSampleRateHz = 22_050

  private let synthesizer = AVSpeechSynthesizer()
  /// Token of the utterance being written. Delegate callbacks for earlier (cancelled) utterances
  /// arrive late through a MainActor hop and must not finish the current one.
  private var activeToken: UInt64?
  private var activeSink: AsyncStream<SynthesisChunk>.Continuation?
  private var nextToken: UInt64 = 0

  public override init() {
    super.init()
    synthesizer.delegate = self
  }

  public func synthesize(text: String, languageCode: String) async throws -> PcmAudioBuffer {
    guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
      return PcmAudioBuffer(samples: [], sampleRateHz: Self.fallbackSampleRateHz, channelCount: 1)
    }
    if activeToken != nil {
      synthesizer.stopSpeaking(at: .immediate)
      finishActive(cancelled: true)
    }
    nextToken &+= 1
    let utterance = TokenedSpeechUtterance(string: text, token: nextToken)
    utterance.voice = AVSpeechSynthesisVoice(language: languageCode)
    let (stream, sink) = AsyncStream<SynthesisChunk>.makeStream()
    activeToken = utterance.token
    activeSink = sink
    // The callback runs on a synthesizer thread: it only copies samples into a Sendable value.
    synthesizer.write(utterance) { @Sendable buffer in
      guard let pcm = buffer as? AVAudioPCMBuffer else { return }
      guard pcm.frameLength > 0 else {
        sink.finish()
        return
      }
      sink.yield(.samples(Self.monoSamples(of: pcm), sampleRateHz: Int(pcm.format.sampleRate)))
    }
    var samples: [Float] = []
    var sampleRateHz = Self.fallbackSampleRateHz
    var wasCancelled = false
    for await chunk in stream {
      switch chunk {
      case .samples(let chunkSamples, let rateHz):
        samples += chunkSamples
        sampleRateHz = rateHz
      case .cancelled:
        wasCancelled = true
      }
    }
    if activeToken == utterance.token {
      activeToken = nil
      activeSink = nil
    }
    if wasCancelled || Task.isCancelled { throw CancellationError() }
    return PcmAudioBuffer(samples: samples, sampleRateHz: sampleRateHz, channelCount: 1)
  }

  public func cancelSynthesis() async {
    synthesizer.stopSpeaking(at: .immediate)
    finishActive(cancelled: true)
  }

  private func finishActive(cancelled: Bool) {
    if cancelled { activeSink?.yield(.cancelled) }
    activeSink?.finish()
    activeSink = nil
    activeToken = nil
  }

  private func utteranceEnded(token: UInt64?) {
    guard let token, token == activeToken else { return }
    // Normally the zero-length buffer already ended the stream; this covers a missing marker.
    finishActive(cancelled: false)
  }

  /// Copies a buffer's samples as mono Float32, averaging channels when there are several.
  nonisolated static func monoSamples(of pcm: AVAudioPCMBuffer) -> [Float] {
    let frames = Int(pcm.frameLength)
    let channels = max(1, Int(pcm.format.channelCount))
    var mono = [Float](repeating: 0, count: frames)
    if let floatData = pcm.floatChannelData {
      for channel in 0..<channels {
        for frame in 0..<frames { mono[frame] += floatData[channel][frame] }
      }
    } else if let intData = pcm.int16ChannelData {
      for channel in 0..<channels {
        for frame in 0..<frames { mono[frame] += Float(intData[channel][frame]) / 32_768 }
      }
    }
    guard channels > 1 else { return mono }
    return mono.map { $0 / Float(channels) }
  }

  public nonisolated func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer,
    didFinish utterance: AVSpeechUtterance
  ) {
    let token = (utterance as? TokenedSpeechUtterance)?.token
    Task { @MainActor in self.utteranceEnded(token: token) }
  }

  public nonisolated func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer,
    didCancel utterance: AVSpeechUtterance
  ) {
    let token = (utterance as? TokenedSpeechUtterance)?.token
    Task { @MainActor in self.utteranceEnded(token: token) }
  }
}

enum SynthesisChunk: Sendable {
  case samples([Float], sampleRateHz: Int)
  case cancelled
}

/// An utterance that carries a monotonically increasing token, so a late delegate callback can be
/// matched to the exact synthesis it belongs to (object addresses can be reused).
final class TokenedSpeechUtterance: AVSpeechUtterance {
  let token: UInt64

  init(string: String, token: UInt64) {
    self.token = token
    super.init(string: string)
  }

  required init?(coder: NSCoder) {
    self.token = 0
    super.init(coder: coder)
  }
}
