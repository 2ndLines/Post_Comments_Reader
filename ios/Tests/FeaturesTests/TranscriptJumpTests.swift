import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

@MainActor
struct TranscriptJumpTests {
  private func entry(_ id: Int, unit: String, ready: Bool, startMs: Int = 0)
    -> PlaybackTranscriptEntry
  {
    PlaybackTranscriptEntry(
      id: id, unitId: unit, speaker: "s\(id)", text: "t\(id)",
      role: id == 0 ? .postBody : .commenter,
      startMs: startMs, durationMs: 5_000, isAudioReady: ready)
  }

  private func make() async -> (NowPlayingViewModel, SpyController) {
    let spy = SpyController()
    await spy.set(.playingCloudPrimary(postId: "p", chapterId: "c", elapsedMs: 0))
    let model = NowPlayingViewModel(
      controller: spy, resumer: spy, seeker: spy, epochMsProvider: { 42 })
    model.onJumpToUnit = { postId, unitId, _ in await spy.record("jump:\(postId):\(unitId)") }
    return (model, spy)
  }

  @Test func `Tapping a block without audio restarts synthesis there and marks it loading`() async {
    let (model, spy) = await make()
    await spy.setEntries([entry(0, unit: "u0", ready: true), entry(1, unit: "u1", ready: false)])
    await model.refresh()
    await model.selectLine(model.transcript[1])
    let calls = await spy.calls
    #expect(calls == ["jump:p:u1"])
    #expect(model.isAwaitingAudio(model.transcript[1]))
    #expect(model.activeLineIndex == 1)
  }

  @Test func `Loading mark clears once the tapped block's audio arrives`() async {
    let (model, spy) = await make()
    await spy.setEntries([entry(0, unit: "u0", ready: false), entry(1, unit: "u1", ready: false)])
    await model.refresh()
    await model.selectLine(model.transcript[1])
    await spy.setEntries([entry(0, unit: "u0", ready: false), entry(1, unit: "u1", ready: true)])
    await model.refresh()
    #expect(model.pendingJumpUnitId == nil)
    #expect(!model.isAwaitingAudio(model.transcript[1]))
    #expect(model.activeLineIndex == 1)
  }

  @Test func `Tapping a block with audio seeks without restarting`() async {
    let (model, spy) = await make()
    await spy.setEntries([
      entry(0, unit: "u0", ready: true), entry(1, unit: "u1", ready: true, startMs: 7_000),
    ])
    await model.refresh()
    await model.selectLine(model.transcript[1])
    let calls = await spy.calls
    #expect(calls == ["seek:7000"])
  }
}
