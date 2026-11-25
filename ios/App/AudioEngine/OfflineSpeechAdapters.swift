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

  public override init() {
    super.init()
    synthesizer.delegate = self
  }

  public func speak(text: String, languageCode: String, rate: Double) async throws {
    let utterance = AVSpeechUtterance(string: text)
    utterance.voice = AVSpeechSynthesisVoice(language: languageCode)
    let clampedRate = Float(min(2.0, max(0.5, rate)))
    utterance.rate = AVSpeechUtteranceDefaultSpeechRate * clampedRate
    await withCheckedContinuation { cont in
      self.continuation?.resume()
      self.continuation = cont
      self.synthesizer.speak(utterance)
    }
  }

  public func stopSpeaking() async {
    synthesizer.stopSpeaking(at: .immediate)
    continuation?.resume()
    continuation = nil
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
    Task { @MainActor in
      self.continuation?.resume()
      self.continuation = nil
    }
  }

  public nonisolated func speechSynthesizer(
    _ synthesizer: AVSpeechSynthesizer,
    didCancel utterance: AVSpeechUtterance
  ) {
    Task { @MainActor in
      self.continuation?.resume()
      self.continuation = nil
    }
  }
}
