import AVFoundation
import Foundation
import Testing

@testable import PostCommentsReader

/// A cancel / finish callback for an earlier utterance must not release a later `speak`.
@MainActor
struct AVSpeechOfflineSynthesizerTests {
  @Test
  func staleDelegateCallbackDoesNotReleaseTheNextUtterance() async throws {
    let synthesizer = AVSpeechOfflineSynthesizer()
    var hasReturned = false
    let speaking = Task { @MainActor in
      try await synthesizer.speak(
        text: String(repeating: "这是一段较长的离线朗读测试文本。", count: 20), languageCode: "zh-CN",
        rate: 1.0)
      hasReturned = true
    }
    try await Task.sleep(nanoseconds: 100_000_000)
    let staleUtterance = TokenedSpeechUtterance(string: "earlier", token: 999)
    synthesizer.speechSynthesizer(AVSpeechSynthesizer(), didCancel: staleUtterance)
    synthesizer.speechSynthesizer(AVSpeechSynthesizer(), didFinish: staleUtterance)
    try await Task.sleep(nanoseconds: 200_000_000)
    #expect(!hasReturned)
    await synthesizer.stopSpeaking()
    _ = try? await speaking.value
    #expect(hasReturned)
  }
}
