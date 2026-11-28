import AVFoundation
import Foundation
import Testing

@testable import PostCommentsReader

/// Drives the real AVAudioEngine graph on the Simulator. Regression for the reported symptoms:
/// pause that does not hold, progress that moves without sound, and silence after the system
/// stops the engine.
@Suite(.serialized)
struct AVAudioEngineRenderBackendTransportTests {
  private static func tone(durationSec: Double) -> PcmAudioBuffer {
    let sampleRateHz = 48_000
    let frames = Int(Double(sampleRateHz) * durationSec)
    let samples = (0..<frames).map {
      Float(0.1 * sin(2.0 * .pi * 440.0 * Double($0) / Double(sampleRateHz)))
    }
    return PcmAudioBuffer(samples: samples, sampleRateHz: sampleRateHz, channelCount: 1)
  }

  private static func waitMs(_ durationMs: Int) async {
    try? await Task.sleep(nanoseconds: UInt64(durationMs) * 1_000_000)
  }

  @Test
  func positionFollowsRenderedAudio() async {
    let backend = AVAudioEngineRenderBackend()
    let span = await backend.scheduleSpeechBuffer(
      Self.tone(durationSec: 2), utteranceId: "u1", chapterId: "ch_01")
    #expect(span == RenderedTrackSpan(startMs: 0, durationMs: 2_000))
    await Self.waitMs(400)
    let snap = await backend.transportSnapshot()
    #expect(snap.isRendering)
    #expect(snap.positionMs > 100 && snap.positionMs < 1_500)
    await backend.stop()
  }

  @Test
  func pauseHoldsThroughLateUtterancesAndFreezesPosition() async {
    let backend = AVAudioEngineRenderBackend()
    await backend.scheduleSpeechBuffer(
      Self.tone(durationSec: 2), utteranceId: "u1", chapterId: "ch_01")
    await Self.waitMs(200)
    await backend.pause()
    let frozen = await backend.transportSnapshot().positionMs
    await backend.scheduleSpeechBuffer(
      Self.tone(durationSec: 1), utteranceId: "u2", chapterId: "ch_01")
    await Self.waitMs(300)
    let later = await backend.transportSnapshot()
    #expect(!later.isRendering)
    #expect(later.positionMs == frozen)
    #expect(later.scheduledEndMs == 3_000)
    await backend.resume()
    await Self.waitMs(200)
    #expect(await backend.transportSnapshot().positionMs > frozen)
    await backend.stop()
  }

  @Test
  func pauseBeforeFirstUtteranceIsHonored() async {
    let backend = AVAudioEngineRenderBackend()
    await backend.pause()
    await backend.scheduleSpeechBuffer(
      Self.tone(durationSec: 1), utteranceId: "u1", chapterId: "ch_01")
    await Self.waitMs(200)
    let held = await backend.transportSnapshot()
    #expect(!held.isRendering)
    #expect(held.positionMs == 0)
    await backend.resume()
    await Self.waitMs(200)
    #expect(await backend.transportSnapshot().isRendering)
    await backend.stop()
  }

  @Test
  func starvedTrackDoesNotRunAheadOfAudio() async {
    let backend = AVAudioEngineRenderBackend()
    await backend.scheduleSpeechBuffer(
      Self.tone(durationSec: 0.2), utteranceId: "u1", chapterId: "ch_01")
    await Self.waitMs(600)
    let starved = await backend.transportSnapshot()
    #expect(!starved.isRendering)
    #expect(starved.positionMs == 200)
    let span = await backend.scheduleSpeechBuffer(
      Self.tone(durationSec: 1), utteranceId: "u2", chapterId: "ch_01")
    #expect(span.startMs == 200)
    await Self.waitMs(300)
    let refilled = await backend.transportSnapshot()
    #expect(refilled.isRendering)
    #expect(refilled.positionMs > 250 && refilled.positionMs < 1_000)
    await backend.stop()
  }

  @Test
  func seekMovesTheAudioNotJustTheClock() async {
    let backend = AVAudioEngineRenderBackend()
    await backend.scheduleSpeechBuffer(
      Self.tone(durationSec: 3), utteranceId: "u1", chapterId: "ch_01")
    await backend.seek(toMilliseconds: 2_000)
    await Self.waitMs(300)
    let snap = await backend.transportSnapshot()
    #expect(snap.isRendering)
    #expect(snap.positionMs > 2_050 && snap.positionMs < 2_800)
    await backend.stop()
  }

  @Test
  func engineConfigurationChangeRecoversWherePlaybackWas() async {
    let backend = AVAudioEngineRenderBackend()
    await backend.scheduleSpeechBuffer(
      Self.tone(durationSec: 3), utteranceId: "u1", chapterId: "ch_01")
    await Self.waitMs(400)
    let before = await backend.transportSnapshot().positionMs
    await backend.simulateSystemEventForTesting(.engineConfigurationChanged)
    await Self.waitMs(300)
    let after = await backend.transportSnapshot()
    #expect(after.isRendering)
    #expect(after.positionMs > before)
    await backend.stop()
  }

  @Test
  func interruptionSuspendsAndFreezesUntilResume() async {
    let backend = AVAudioEngineRenderBackend()
    await backend.scheduleSpeechBuffer(
      Self.tone(durationSec: 3), utteranceId: "u1", chapterId: "ch_01")
    await Self.waitMs(200)
    await backend.simulateSystemEventForTesting(.interruptionBegan)
    let frozen = await backend.transportSnapshot()
    #expect(frozen.isSuspendedBySystem)
    #expect(!frozen.isRendering)
    await backend.simulateSystemEventForTesting(.interruptionEnded(shouldResume: true))
    await Self.waitMs(300)
    // The backend only reports the hint; resuming is the engine's decision.
    let ended = await backend.transportSnapshot()
    #expect(ended.positionMs == frozen.positionMs)
    #expect(ended.canResumeAfterInterruption)
    #expect(!ended.isRendering)
    await backend.resume()
    await Self.waitMs(200)
    let resumed = await backend.transportSnapshot()
    #expect(resumed.isRendering)
    #expect(!resumed.isSuspendedBySystem)
    await backend.stop()
  }

  @Test
  func pauseAfterStarvationDoesNotJumpAheadOnResume() async {
    let backend = AVAudioEngineRenderBackend()
    await backend.scheduleSpeechBuffer(
      Self.tone(durationSec: 0.2), utteranceId: "u1", chapterId: "ch_01")
    await Self.waitMs(600)
    await backend.pause()
    await backend.scheduleSpeechBuffer(
      Self.tone(durationSec: 1), utteranceId: "u2", chapterId: "ch_01")
    await backend.resume()
    await Self.waitMs(150)
    let snap = await backend.transportSnapshot()
    #expect(snap.isRendering)
    #expect(snap.positionMs > 220 && snap.positionMs < 600)
    await backend.stop()
  }

  @Test
  func positionIsTrackTimeAtFasterRates() async {
    let backend = AVAudioEngineRenderBackend()
    await backend.setPlaybackRate(2.0)
    await backend.scheduleSpeechBuffer(
      Self.tone(durationSec: 3), utteranceId: "u1", chapterId: "ch_01")
    await Self.waitMs(500)
    let positionMs = await backend.transportSnapshot().positionMs
    #expect(positionMs > 700 && positionMs < 1_400)
    await backend.stop()
  }

  @Test
  func positionIsTrackTimeAt075xRate() async {
    let backend = AVAudioEngineRenderBackend()
    await backend.setPlaybackRate(0.75)
    await backend.scheduleSpeechBuffer(
      Self.tone(durationSec: 3), utteranceId: "u1", chapterId: "ch_01")
    await Self.waitMs(600)
    let positionMs = await backend.transportSnapshot().positionMs
    #expect(positionMs > 200 && positionMs < 600)
    await backend.stop()
  }

  @Test
  func realInterruptionNotificationSuspends() async {
    let backend = AVAudioEngineRenderBackend()
    await backend.scheduleSpeechBuffer(
      Self.tone(durationSec: 2), utteranceId: "u1", chapterId: "ch_01")
    await Self.waitMs(100)
    NotificationCenter.default.post(
      name: AVAudioSession.interruptionNotification, object: nil,
      userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue])
    await Self.waitMs(100)
    #expect(await backend.transportSnapshot().isSuspendedBySystem)
    await backend.stop()
  }

  @Test
  func releasedSpeechCanBeRestoredAndPlayedAgain() async {
    let backend = AVAudioEngineRenderBackend(retainBehindMs: 100)
    await backend.scheduleSpeechBuffer(
      Self.tone(durationSec: 0.3), utteranceId: "u1", chapterId: "ch_01")
    await backend.scheduleSpeechBuffer(
      Self.tone(durationSec: 2), utteranceId: "u2", chapterId: "ch_01")
    await Self.waitMs(700)
    _ = await backend.transportSnapshot()  // releases u1, now > 100 ms behind
    let released = await backend.unloadedSpeechSpans(fromMs: 0, throughMs: 300)
    #expect(released == [RenderedTrackSpan(startMs: 0, durationMs: 300)])
    await backend.restoreSpeech(Self.tone(durationSec: 0.3), atMilliseconds: 0)
    #expect(await backend.unloadedSpeechSpans(fromMs: 0, throughMs: 300).isEmpty)
    await backend.seek(toMilliseconds: 0)
    await Self.waitMs(150)
    let snap = await backend.transportSnapshot()
    #expect(snap.isRendering)
    #expect(snap.positionMs > 50 && snap.positionMs < 600)
    await backend.stop()
  }
}
