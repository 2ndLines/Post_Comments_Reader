import SharedKit
import XCTest

@testable import PostCommentsReader

private actor SpyController: PlaybackControlling, PlaybackResuming, PlaybackSeeking {
  var state: PlaybackSessionState = .paused(postId: "p", chapterId: "c", elapsedMs: 1_000)
  private(set) var calls: [String] = []
  func set(_ value: PlaybackSessionState) { state = value }
  func currentState() async -> PlaybackSessionState { state }
  func startPlayback(postId: String, preferences: DirectorPreferences) async throws {
    calls.append("start:\(postId)")
  }
  func pausePlayback() async { calls.append("pause") }
  func resumePlayback() async { calls.append("resume") }
  func setPlaybackRate(_ rate: Double) async { calls.append("rate:\(rate)") }
  func seek(toMilliseconds position: Int) async { calls.append("seek:\(position)") }
  func handleRemoteNextChapter() async { calls.append("next") }
  func handleRemotePreviousOrRewind(prevGuardSec: Double, rewindStepSec: Double) async {
    calls.append("prev:\(prevGuardSec):\(rewindStepSec)")
  }
  func addBookmarkAtCurrentPosition(nowEpochMs: Int64) async throws {
    calls.append("bookmark:\(nowEpochMs)")
  }
  func setLockScreenPrivacyEnabled(_ isEnabled: Bool) async { calls.append("privacy:\(isEnabled)") }
}

@MainActor
final class NowPlayingViewModelTests: XCTestCase {
  private func make() -> (NowPlayingViewModel, SpyController) {
    let spy = SpyController()
    return (
      NowPlayingViewModel(controller: spy, resumer: spy, seeker: spy, epochMsProvider: { 42 }), spy
    )
  }

  func testEachButtonCallsCoreOnce() async {
    let (model, spy) = make()
    await model.refresh()
    await model.togglePlayPause()
    await spy.set(.playingCloudPrimary(postId: "p", chapterId: "c", elapsedMs: 0))
    await model.refresh()
    await model.togglePlayPause()
    await model.nextChapter()
    await model.previousOrRewind()
    await model.addBookmark()
    await model.setRate(1.5)
    await model.setLockScreenPrivacy(true)
    let calls = await spy.calls
    XCTAssertEqual(
      calls,
      ["resume", "pause", "next", "prev:3.0:10.0", "bookmark:42", "rate:1.5", "privacy:true"])
  }

  func testSixStatesMapToScreens() {
    let cases: [(PlaybackSessionState, String, Bool)] = [
      (.idle, NowPlayingCopy.idle, false),
      (.buffering(postId: "p"), NowPlayingCopy.buffering, true),
      (
        .playingCloudPrimary(postId: "p", chapterId: "c", elapsedMs: 5), NowPlayingCopy.playing,
        true
      ),
      (
        .playingCloudHedgedSecondary(postId: "p", chapterId: "c", elapsedMs: 5),
        NowPlayingCopy.hedged, true
      ),
      (
        .playingLocalOfflineFallback(postId: "p", reason: .clientNetworkDisconnected),
        NowPlayingCopy.offlineFallback, true
      ),
      (.haltedIntegrityViolation(postId: "p", unitId: "u"), NowPlayingCopy.integrityHalted, true),
    ]
    for (state, text, _) in cases {
      XCTAssertEqual(NowPlayingDisplay(state: state).statusText, text)
    }
    XCTAssertTrue(NowPlayingDisplay(state: .buffering(postId: "p")).isBuffering)
    XCTAssertEqual(NowPlayingDisplay(state: .idle), NowPlayingDisplay.idle)
  }

  func testIntegrityHaltStopsPlayingAndDisablesControls() async {
    let (model, spy) = make()
    await spy.set(.haltedIntegrityViolation(postId: "p", unitId: "u"))
    await model.refresh()
    XCTAssertFalse(model.display.isPlaying)
    XCTAssertFalse(model.display.controlsEnabled)
    XCTAssertEqual(model.display.banner.message, NowPlayingCopy.integrityHalted)
    await model.togglePlayPause()
    await model.nextChapter()
    let calls = await spy.calls
    XCTAssertTrue(calls.isEmpty)
  }

  func testMidPostQuotaExhaustionShowsOfflineHandover() {
    let display = NowPlayingDisplay(
      state: .playingLocalOfflineFallback(postId: "p", reason: .midPostQuotaExhaustedHandover))
    XCTAssertTrue(display.isPlaying)
    XCTAssertEqual(display.banner.message, NowPlayingCopy.quotaHandover)
  }

  func testPreferenceChangeRestartsCurrentPostWithClosedValues() async {
    let (model, spy) = make()
    await model.refresh()
    await model.update(preferences: model.preferences.setting(\.isOpMustRead, to: false))
    XCTAssertFalse(model.preferences.isOpMustRead)
    XCTAssertEqual(model.preferences.mode, .roundtable)
    let calls = await spy.calls
    XCTAssertEqual(calls, ["start:p"])
  }

  func testTappingABlockSeeksToItAndResumesWhenPaused() async {
    let (model, spy) = make()
    await model.refresh()
    let line = model.transcript[2]
    await model.selectLine(line)
    let calls = await spy.calls
    XCTAssertEqual(calls, ["seek:\(line.startMs)", "resume"])
  }

  func testTappingABlockWhilePlayingOnlySeeks() async {
    let (model, spy) = make()
    await spy.set(.playingCloudPrimary(postId: "p", chapterId: "c", elapsedMs: 0))
    await model.refresh()
    await model.selectLine(model.transcript[3])
    let calls = await spy.calls
    XCTAssertEqual(calls, ["seek:\(model.transcript[3].startMs)"])
  }

  func testBlocksAreInertWhenIntegrityHalted() async {
    let (model, spy) = make()
    await spy.set(.haltedIntegrityViolation(postId: "p", unitId: "u"))
    await model.refresh()
    await model.selectLine(model.transcript[1])
    let calls = await spy.calls
    XCTAssertTrue(calls.isEmpty)
  }

  func testActiveLineFollowsElapsedTime() async {
    let (model, spy) = make()
    for (elapsed, expected) in [(0, 0), (29_999, 0), (30_000, 1), (55_000, 2), (115_000, 4)] {
      await spy.set(.playingCloudPrimary(postId: "p", chapterId: "c", elapsedMs: elapsed))
      await model.refresh()
      XCTAssertEqual(model.activeLineIndex, expected, "at \(elapsed) ms")
    }
  }

  func testTranscriptShape() {
    XCTAssertEqual(StubTranscript.lines.first?.role, .postBody)
    XCTAssertTrue(StubTranscript.lines.contains { $0.isImageOnly })
    XCTAssertTrue(StubTranscript.lines.contains { $0.isIndented })
  }

  func testLockScreenMetadataHidesTitleWhenPrivate() {
    let source = SensitiveNowPlayingSource(
      postId: "p", postTitle: "标题", authorLabel: "作者", chapterTitle: "章", subtitleSnippet: nil,
      hasArtwork: true, elapsedSec: 3, durationSec: 60, playbackRate: 1)
    let open = LockScreenPrivacyGuard.filterMetadata(source: source, isPrivacyEnabled: false)
    XCTAssertEqual(open.title, "标题")
    XCTAssertEqual(open.chapterTitle, "章")
    let hidden = LockScreenPrivacyGuard.filterMetadata(source: source, isPrivacyEnabled: true)
    XCTAssertNil(hidden.artist)
    XCTAssertFalse(hidden.hasArtwork)
    XCTAssertFalse(hidden.title.contains("标题"))
  }

  func testCopyHasNoPlatformVanityWording() {
    for text in NowPlayingCopy.allStrings {
      for word in ["点赞", "浏览量", "层主", "一楼", "二楼"] { XCTAssertFalse(text.contains(word)) }
    }
  }
}

@MainActor
final class PlaylistViewModelTests: XCTestCase {
  private func card(_ id: String) -> PostCardModel {
    PostCardModel(
      postId: id, title: id, sourceDomain: "x.com", excerpt: nil, mediaKind: .none, isSample: false,
      isFavorite: false)
  }

  func testQueueOrderingAndRemoval() async {
    let cards = ["a", "b", "c"].map(card)
    let queue = InMemoryPlaybackQueue(catalog: cards)
    let model = PlaylistViewModel(queue: queue)
    for card in cards { await queue.appendToQueue(postId: card.postId) }
    await queue.insertNext(postId: "c")
    await model.refresh()
    XCTAssertEqual(model.items.map(\.postId), ["c", "a", "b"])
    await model.move(cards[1], by: -1)
    XCTAssertEqual(model.items.map(\.postId), ["c", "b", "a"])
    await model.move(cards[2], by: -5)
    XCTAssertEqual(model.items.first?.postId, "c")
    await model.remove(cards[1])
    XCTAssertEqual(model.items.map(\.postId), ["c", "a"])
    await model.remove(card("c"))
    await model.remove(card("a"))
    XCTAssertTrue(model.isEmpty)
  }
}
