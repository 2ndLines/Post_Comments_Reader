import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

actor SpyController: PlaybackControlling, PlaybackResuming, PlaybackSeeking {
  var state: PlaybackSessionState = .paused(postId: "p", chapterId: "c", elapsedMs: 1_000)
  var entries: [PlaybackTranscriptEntry] = []
  var domain: String?
  var sourceLang: String?
  var needsRetry = false
  func setNeedsRetry(_ value: Bool) { needsRetry = value }
  func playbackNeedsRetry() async -> Bool { needsRetry }
  private(set) var calls: [String] = []
  func set(_ value: PlaybackSessionState) { state = value }
  func setEntries(_ value: [PlaybackTranscriptEntry]) { entries = value }
  func setDomain(_ value: String?) { domain = value }
  func setSourceLang(_ value: String?) { sourceLang = value }
  func record(_ call: String) { calls.append(call) }
  func currentState() async -> PlaybackSessionState { state }
  func startPlayback(postId: String, preferences: DirectorPreferences) async throws {
    calls.append("start:\(postId)")
  }
  func pausePlayback() async { calls.append("pause") }
  func resumePlayback() async { calls.append("resume") }
  func togglePlayPause() async -> PlaybackToggleOutcome {
    switch state {
    case .paused:
      calls.append("resume")
      return .resumed
    case .idle, .haltedIntegrityViolation:
      return .ignored
    default:
      calls.append("pause")
      return .paused
    }
  }
  func setPlaybackRate(_ rate: Double) async { calls.append("rate:\(rate)") }
  func seek(toMilliseconds position: Int) async { calls.append("seek:\(position)") }
  func handleRemoteNextChapter() async { calls.append("next") }
  func handleRemotePreviousChapter() async { calls.append("prev") }
  func addBookmarkAtCurrentPosition(nowEpochMs: Int64) async throws {
    calls.append("bookmark:\(nowEpochMs)")
  }
  func setLockScreenPrivacyEnabled(_ isEnabled: Bool) async { calls.append("privacy:\(isEnabled)") }
  func transcriptEntries(forPostId postId: String) async -> [PlaybackTranscriptEntry] { entries }
  func currentPostSourceDomain() async -> String? { domain }
  func currentPostSourceLang() async -> String? { sourceLang }
}

@MainActor
struct NowPlayingViewModelTests {
  private static let sampleEntries: [PlaybackTranscriptEntry] = [
    PlaybackTranscriptEntry(
      id: 0, speaker: "author_a", text: "Body", role: .postBody, startMs: 0, durationMs: 30_000),
    PlaybackTranscriptEntry(
      id: 1, speaker: "主持人", text: "Intro", role: .host, startMs: 30_000, durationMs: 20_000),
    PlaybackTranscriptEntry(
      id: 2, speaker: "user_1", text: "Comment", role: .commenter, startMs: 50_000,
      durationMs: 30_000),
    PlaybackTranscriptEntry(
      id: 3, speaker: "author_a", text: "Reply", role: .reply, startMs: 80_000, durationMs: 30_000),
    PlaybackTranscriptEntry(
      id: 4, speaker: "user_2", text: "", role: .imageOnly, startMs: 110_000, durationMs: 10_000),
  ]

  private func make(withSampleEntries: Bool = true) async -> (NowPlayingViewModel, SpyController) {
    let spy = SpyController()
    if withSampleEntries {
      await spy.setEntries(Self.sampleEntries)
    }
    return (
      NowPlayingViewModel(controller: spy, resumer: spy, seeker: spy, epochMsProvider: { 42 }), spy
    )
  }

  @Test func `Each button calls core once`() async {
    let (model, spy) = await make()
    await model.refresh()
    await model.togglePlayPause()
    await spy.set(.playingCloudPrimary(postId: "p", chapterId: "c", elapsedMs: 0))
    await model.refresh()
    await model.togglePlayPause()
    await model.nextChapter()
    await model.previousChapter()
    await model.setRate(1.5)
    await model.setLockScreenPrivacy(true)
    let calls = await spy.calls
    #expect(
      calls == [
        "resume", "pause", "next", "prev", "rate:1.5", "privacy:true",
      ])
  }

  @Test func `testRateChoicesMatchPrdV14FiveTiers`() async {
    #expect(NowPlayingViewModel.rateChoices == [0.75, 1.0, 1.25, 1.5, 2.0])
    let (model, spy) = await make()
    #expect(model.rate == 1.0)
    #expect(model.rateLabel == "1.0x")

    await model.setRate(0.75)
    #expect(model.rate == 0.75)
    #expect(model.rateLabel == "0.75x")

    await spy.set(.playingCloudPrimary(postId: "p2", chapterId: "ch_01", elapsedMs: 0))
    await model.refresh()
    #expect(model.rate == 0.75)

    await model.setRate(2.0)
    await model.cycleRate()
    #expect(model.rate == 0.75)

    await model.setRate(.nan)
    #expect(model.rate == 1.0)
    await model.setRate(0.5)
    #expect(model.rate == 0.75)
    await model.setRate(3.0)
    #expect(model.rate == 2.0)

    let calls = await spy.calls
    #expect(calls == ["rate:0.75", "rate:2.0", "rate:0.75", "rate:1.0", "rate:0.75", "rate:2.0"])
  }

  /// Regression: a failed stream kept the "generating" spinner, so tapping play looked dead.
  @Test func `Failed playback replaces the generating placeholder`() async {
    let (model, spy) = await make(withSampleEntries: false)
    await spy.set(.paused(postId: "p", chapterId: "c", elapsedMs: 0))
    await spy.setNeedsRetry(true)
    await model.refresh()
    #expect(model.isPlaybackFailed)
    await spy.setNeedsRetry(false)
    await model.refresh()
    #expect(!model.isPlaybackFailed)
  }

  @Test func `Tapping during buffering pauses instead of restarting the stream`() async {
    let (model, spy) = await make()
    await spy.set(.buffering(postId: "p"))
    await model.refresh()
    await model.togglePlayPause()
    #expect(await spy.calls == ["pause"])
  }

  @Test func `Six states map to screens`() {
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
      #expect(NowPlayingDisplay(state: state).statusText == text)
    }
    #expect(NowPlayingDisplay(state: .buffering(postId: "p")).isBuffering)
    #expect(NowPlayingDisplay(state: .idle) == NowPlayingDisplay.idle)
  }

  @Test func `Integrity halt stops playing and disables controls`() async {
    let (model, spy) = await make()
    await spy.set(.haltedIntegrityViolation(postId: "p", unitId: "u"))
    await model.refresh()
    #expect(!model.display.isPlaying)
    #expect(!model.display.controlsEnabled)
    #expect(model.display.banner.message == NowPlayingCopy.integrityHalted)
    await model.togglePlayPause()
    await model.nextChapter()
    let calls = await spy.calls
    #expect(calls.isEmpty)
  }

  @Test func `Mid post quota exhaustion shows offline handover`() {
    let display = NowPlayingDisplay(
      state: .playingLocalOfflineFallback(postId: "p", reason: .midPostQuotaExhaustedHandover))
    #expect(display.isPlaying)
    #expect(display.banner.message == NowPlayingCopy.quotaHandover)
  }

  @Test func `Preference change restarts current post with closed values`() async {
    let (model, spy) = await make()
    await model.refresh()
    await model.update(preferences: model.preferences.setting(\.isOpMustRead, to: false))
    #expect(!model.preferences.isOpMustRead)
    #expect(model.preferences.mode == .roundtable)
    let calls = await spy.calls
    #expect(calls == ["start:p"])
  }

  @Test func `Tapping a block seeks to it and resumes when paused`() async {
    let (model, spy) = await make()
    await model.refresh()
    let line = model.transcript[2]
    await model.selectLine(line)
    let calls = await spy.calls
    #expect(calls == ["seek:\(line.startMs)", "resume"])
  }

  @Test func `Tapping a block while playing only seeks`() async {
    let (model, spy) = await make()
    await spy.set(.playingCloudPrimary(postId: "p", chapterId: "c", elapsedMs: 0))
    await model.refresh()
    await model.selectLine(model.transcript[3])
    let calls = await spy.calls
    #expect(calls == ["seek:\(model.transcript[3].startMs)"])
  }

  @Test func `Blocks are inert when integrity halted`() async {
    let (model, spy) = await make()
    await spy.set(.haltedIntegrityViolation(postId: "p", unitId: "u"))
    await model.refresh()
    await model.selectLine(model.transcript[1])
    let calls = await spy.calls
    #expect(calls.isEmpty)
  }

  @Test func `Active line follows elapsed time`() async {
    let (model, spy) = await make()
    for (elapsed, expected) in [(0, 0), (29_999, 0), (30_000, 1), (55_000, 2), (115_000, 4)] {
      await spy.set(.playingCloudPrimary(postId: "p", chapterId: "c", elapsedMs: elapsed))
      await model.refresh()
      #expect(model.activeLineIndex == expected, "at \(elapsed) ms")
    }
  }

  @Test func `Starts empty without hardcoded stub transcript and gates options`() async {
    let (model, spy) = await make(withSampleEntries: false)
    #expect(model.transcript.isEmpty)
    #expect(model.totalDurationMs == 0)

    await spy.setSourceLang("sw-KE")
    await spy.setDomain("www.reddit.com")
    await model.refresh()
    #expect(model.currentPlatformName == "Reddit")
    #expect(model.isOriginalAudioDisabled)

    await model.setReadingMode(.original)
    #expect(model.readingMode == .auto)

    await model.update(preferences: DirectorPreferences(mode: .rapidFire, densityTier: .deep))
    #expect(model.preferences.densityTier == .standard)

    model.updateSubscriptionTier(.pro)
    await model.update(preferences: DirectorPreferences(mode: .rapidFire, densityTier: .deep))
    #expect(model.preferences.densityTier == .deep)
    #expect(PlatformName.display(for: "public.samples.internal") == String(appLocalized: "精选样帖"))
  }

  @Test func `Transcript shape`() {
    #expect((StubTranscript.lines.first?.role) == .postBody)
    #expect(StubTranscript.lines.contains { $0.isImageOnly })
    #expect(StubTranscript.lines.contains { $0.isIndented })
  }

  @Test func `Lock screen metadata hides title when private`() {
    let source = SensitiveNowPlayingSource(
      postId: "p", postTitle: "标题", authorLabel: "作者", chapterTitle: "章", subtitleSnippet: nil,
      hasArtwork: true, elapsedSec: 3, durationSec: 60, playbackRate: 1)
    let open = LockScreenPrivacyGuard.filterMetadata(source: source, isPrivacyEnabled: false)
    #expect(open.title == "标题")
    #expect(open.chapterTitle == "章")
    let hidden = LockScreenPrivacyGuard.filterMetadata(source: source, isPrivacyEnabled: true)
    #expect(hidden.artist == nil)
    #expect(!hidden.hasArtwork)
    #expect(!hidden.title.contains("标题"))
  }

  @Test func `Copy has no platform vanity wording`() {
    for text in NowPlayingCopy.allStrings {
      for word in ["点赞", "浏览量", "层主", "一楼", "二楼"] { #expect(!text.contains(word)) }
    }
  }
}

@MainActor
struct PlaylistViewModelTests {
  private func card(_ id: String) -> PostCardModel {
    PostCardModel(
      postId: id, title: id, sourceDomain: "x.com", excerpt: nil, mediaKind: .none, isSample: false,
      isFavorite: false)
  }

  @Test func `Queue ordering and removal`() async {
    let cards = ["a", "b", "c"].map(card)
    let queue = InMemoryPlaybackQueue(catalog: cards)
    let model = PlaylistViewModel(queue: queue)
    for card in cards { await queue.appendToQueue(postId: card.postId) }
    await queue.insertNext(postId: "c")
    await model.refresh()
    #expect(model.items.map(\.postId) == ["c", "a", "b"])
    await model.move(cards[1], by: -1)
    #expect(model.items.map(\.postId) == ["c", "b", "a"])
    await model.move(cards[2], by: -5)
    #expect((model.items.first?.postId) == "c")
    await model.remove(cards[1])
    #expect(model.items.map(\.postId) == ["c", "a"])
    await model.remove(card("c"))
    await model.remove(card("a"))
    #expect(model.isEmpty)
  }
}
