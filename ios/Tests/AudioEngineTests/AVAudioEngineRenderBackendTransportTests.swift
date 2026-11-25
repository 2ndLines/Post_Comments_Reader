import Foundation
import Testing

@testable import PostCommentsReader

/// Regression: user-visible transport state (play / pause) must always match the real AVAudioPlayerNode.
struct AVAudioEngineRenderBackendTransportTests {
  private static func tone(durationSec: Double = 0.5) -> PcmAudioBuffer {
    let frames = Int(48_000 * durationSec)
    let samples = (0..<frames).map { Float(0.1 * sin(2.0 * .pi * 440.0 * Double($0) / 48_000.0)) }
    return PcmAudioBuffer(samples: samples, sampleRateHz: 48_000, channelCount: 1)
  }

  @Test
  func scheduleStartsPlaybackWhenNotPaused() async {
    let backend = AVAudioEngineRenderBackend()
    await backend.scheduleSpeechBuffer(Self.tone(), utteranceId: "u1", chapterId: "ch_01")
    let snap = await backend.transportSnapshot()
    #expect(snap.isEngineRunning)
    #expect(snap.isSpeechNodePlaying)
    await backend.stop()
  }

  @Test
  func lateUtteranceDoesNotResurrectPausedPlayback() async {
    let backend = AVAudioEngineRenderBackend()
    await backend.scheduleSpeechBuffer(Self.tone(), utteranceId: "u1", chapterId: "ch_01")
    await backend.pause()
    #expect(await backend.transportSnapshot().isSpeechNodePlaying == false)

    // Streaming keeps delivering utterances after the user pressed pause.
    await backend.scheduleSpeechBuffer(Self.tone(), utteranceId: "u2", chapterId: "ch_01")
    #expect(await backend.transportSnapshot().isSpeechNodePlaying == false)
    await backend.stop()
  }

  @Test
  func pauseBeforeFirstUtteranceIsHonored() async {
    let backend = AVAudioEngineRenderBackend()
    await backend.pause()
    await backend.scheduleSpeechBuffer(Self.tone(), utteranceId: "u1", chapterId: "ch_01")
    #expect(await backend.transportSnapshot().isSpeechNodePlaying == false)
    await backend.resume()
    #expect(await backend.transportSnapshot().isSpeechNodePlaying)
    await backend.stop()
  }

  @Test
  func scheduleRestartsEngineStoppedBySystem() async {
    let backend = AVAudioEngineRenderBackend()
    await backend.scheduleSpeechBuffer(Self.tone(), utteranceId: "u1", chapterId: "ch_01")
    await backend.simulateEngineStopForTesting()  // interruption / route change mid-stream
    await backend.scheduleSpeechBuffer(Self.tone(), utteranceId: "u2", chapterId: "ch_01")
    let snap = await backend.transportSnapshot()
    #expect(snap.isEngineRunning)
    #expect(snap.isSpeechNodePlaying)
    await backend.stop()
  }

  @Test
  func resumeRestartsStoppedEngine() async {
    let backend = AVAudioEngineRenderBackend()
    await backend.scheduleSpeechBuffer(Self.tone(), utteranceId: "u1", chapterId: "ch_01")
    await backend.pause()
    await backend.simulateEngineStopForTesting()  // what an interruption / route change does
    #expect(await backend.transportSnapshot().isEngineRunning == false)
    await backend.resume()
    let snap = await backend.transportSnapshot()
    #expect(snap.isEngineRunning)
    #expect(snap.isSpeechNodePlaying)
    await backend.stop()
  }
}
