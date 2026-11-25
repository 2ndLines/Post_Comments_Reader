import AVFoundation
import Foundation
import Testing

@testable import PostCommentsReader

/// The system synthesizer must produce PCM without playing it, cancel cleanly, and ignore late
/// delegate callbacks that belong to an earlier utterance.
@MainActor
struct SystemLocalSpeechSynthesizerTests {
  @Test
  func synthesizesSpeechIntoPcmWithoutPlayingIt() async throws {
    let synthesizer = SystemLocalSpeechSynthesizer()
    let speech = try await synthesizer.synthesize(
      text: "这是一个本地语音合成测试句子。", languageCode: "zh-CN")
    #expect(speech.channelCount == 1)
    #expect(speech.sampleRateHz > 0)
    let durationSec = Double(speech.frameCount) / Double(speech.sampleRateHz)
    #expect(durationSec > 0.5)
    #expect(speech.samples.contains { abs($0) > 0.001 })
  }

  @Test
  func emptyTextYieldsAnEmptyBufferInsteadOfHanging() async throws {
    let synthesizer = SystemLocalSpeechSynthesizer()
    let speech = try await synthesizer.synthesize(text: "  ", languageCode: "zh-CN")
    #expect(speech.frameCount == 0)
  }

  @Test
  func cancellingStopsTheSynthesisInProgress() async throws {
    let synthesizer = SystemLocalSpeechSynthesizer()
    let running = Task { @MainActor in
      try await synthesizer.synthesize(
        text: String(repeating: "这是一段较长的本地朗读测试文本。", count: 40), languageCode: "zh-CN")
    }
    try await Task.sleep(nanoseconds: 50_000_000)
    await synthesizer.cancelSynthesis()
    await #expect(throws: CancellationError.self) { try await running.value }
  }

  @Test
  func staleDelegateCallbackDoesNotEndTheCurrentSynthesis() async throws {
    let synthesizer = SystemLocalSpeechSynthesizer()
    let text = String(repeating: "这是一段较长的本地朗读测试文本。", count: 10)
    let running = Task { @MainActor in
      try await synthesizer.synthesize(text: text, languageCode: "zh-CN")
    }
    try await Task.sleep(nanoseconds: 20_000_000)
    let staleUtterance = TokenedSpeechUtterance(string: "earlier", token: 999)
    synthesizer.speechSynthesizer(AVSpeechSynthesizer(), didCancel: staleUtterance)
    synthesizer.speechSynthesizer(AVSpeechSynthesizer(), didFinish: staleUtterance)
    let speech = try await running.value
    // A stale callback cutting it short would leave only a fragment of the ~15 s of speech.
    #expect(Double(speech.frameCount) / Double(speech.sampleRateHz) > 5)
  }
}
