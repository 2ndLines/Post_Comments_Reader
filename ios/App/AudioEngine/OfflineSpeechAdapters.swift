import AVFoundation
import Foundation

public protocol OfflineSpeechSynthesizing: Sendable {
  /// Returns once the text finished, was cancelled by `stopSpeaking()`, or failed.
  func speak(text: String, languageCode: String, rate: Double) async throws
  func stopSpeaking() async
  /// Holds the current utterance; `speak` keeps waiting until `continueSpeaking()`.
  func pauseSpeaking() async
  func continueSpeaking() async
}

extension OfflineSpeechSynthesizing {
  public func pauseSpeaking() async {}
  public func continueSpeaking() async {}
}

public protocol OfflineTextTranslating: Sendable {
  func isLanguagePackAvailable(from sourceLang: String, to targetLang: String) async -> Bool
  func translate(text: String, from sourceLang: String, to targetLang: String) async throws
    -> String
}

public struct SystemUnavailableOfflineTranslator: OfflineTextTranslating {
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

@MainActor
public final class AVSpeechOfflineSynthesizer: NSObject, OfflineSpeechSynthesizing,
  AVSpeechSynthesizerDelegate
{
  private let synthesizer = AVSpeechSynthesizer()
  private var continuation: CheckedContinuation<Void, Never>?
  /// Token of the utterance `continuation` waits for. Callbacks for earlier (cancelled) utterances
  /// arrive late through a MainActor hop and must not release the current one.
  private var awaitedToken: UInt64?
  private var nextToken: UInt64 = 0

  public override init() {
    super.init()
    synthesizer.delegate = self
  }

  public func speak(text: String, languageCode: String, rate: Double) async throws {
    nextToken &+= 1
    let utterance = TokenedSpeechUtterance(string: text, token: nextToken)
    utterance.voice = AVSpeechSynthesisVoice(language: languageCode)
    let clampedRate = Float(min(2.0, max(0.5, rate)))
    utterance.rate = AVSpeechUtteranceDefaultSpeechRate * clampedRate
    await withCheckedContinuation { cont in
      self.releaseAwaitedUtterance()
      self.continuation = cont
      self.awaitedToken = utterance.token
      self.synthesizer.speak(utterance)
    }
  }

  public func stopSpeaking() async {
    synthesizer.stopSpeaking(at: .immediate)
    releaseAwaitedUtterance()
  }

  private func releaseAwaitedUtterance() {
    continuation?.resume()
    continuation = nil
    awaitedToken = nil
  }

  private func utteranceEnded(token: UInt64?) {
    guard let token, token == awaitedToken else { return }
    releaseAwaitedUtterance()
  }

  public func pauseSpeaking() async {
    synthesizer.pauseSpeaking(at: .word)
  }

  public func continueSpeaking() async {
    synthesizer.continueSpeaking()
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

/// An utterance that carries a monotonically increasing token, so a late delegate callback can be
/// matched to the exact `speak` call it belongs to (object addresses can be reused).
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
