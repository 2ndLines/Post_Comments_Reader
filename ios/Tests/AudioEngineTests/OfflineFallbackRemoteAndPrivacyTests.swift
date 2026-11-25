import CryptoKit
import Foundation
import SharedKit
import XCTest

@testable import PostCommentsReader

final class OfflineFallbackRemoteAndPrivacyTests: XCTestCase {
  func testQuotaExhaustedHandoverFinishesCurrentSegmentAndReadsRemainingOffline() async throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_handover_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }

    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)
    let u1 = CanonicalUnit(
      unitId: "u_1", unitKind: .postBody, authorId: "op", isAnonymous: false, parentId: nil,
      rawText: "第一段云端正常播放的完整内容。"
    )
    let u2 = CanonicalUnit(
      unitId: "u_2", unitKind: .comment, authorId: "c1", isAnonymous: false, parentId: nil,
      rawText: "第二段配额归零后由本机离线不断句续读的内容。"
    )
    let u3 = CanonicalUnit(
      unitId: "u_3", unitKind: .comment, authorId: "c2", isAnonymous: false, parentId: nil,
      rawText: "第三段跨语种译文兜底。"
    )
    let post = CanonicalPost(
      postId: "post_handover",
      sourceUrl: "https://example.com/h",
      sourceDomain: "example.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [u1, u2, u3]
    )
    try await postStore.savePost(post, nowEpochMs: 1_763_600_000_000)

    let pcm1 = PcmAudioCodec.encodePcmFloat32(
      PcmAudioBuffer(
        samples: Array(repeating: 0.05, count: 4800), sampleRateHz: 48_000, channelCount: 1)
    )
    let sha1 = SHA256.hash(data: pcm1).map { String(format: "%02x", $0) }.joined()

    let events =
      "data: {\"event\":\"session_meta\",\"ephemeral_task_id\":\"tsk_ho_01\",\"detected_source_lang\":\"zh-CN\",\"effective_target_lang\":\"zh-CN\",\"need_translation\":false,\"effective_cache_domain\":\"PUBLIC\",\"compliance_flags\":{\"ai_generated_disclosure\":true,\"deep_synthesis_watermark\":false},\"override_rejected_reason\":null}\n\n"
      + "data: {\"event\":\"chapter_open\",\"chapter_id\":\"ch_01\",\"chapter_index\":0,\"title\":\"主楼\",\"earcon_cue\":\"TOPIC_SWITCH\"}\n\n"
      + "data: {\"event\":\"utterance_ready\",\"utterance_seq\":1,\"utterance_id\":\"utt_1\",\"chapter_id\":\"ch_01\",\"utterance_kind\":\"SAME_LANG_VERBATIM\",\"unit_id\":\"u_1\",\"text_sha256\":\"\(u1.textSha256)\",\"voice_slot\":\"OP_DEDICATED\",\"emotion\":\"NEUTRAL\",\"pause_before_ms\":200,\"audio_descriptor\":{\"stream_url\":\"https://global-edge.reader.internal/h1.pcm\",\"duration_ms\":100,\"audio_sha256\":\"\(sha1)\"}}\n\n"
      + "data: {\"event\":\"metering_checkpoint\",\"billed_standard_duration_ms\":100,\"remaining_quota_ms\":0}\n\n"
      + "data: {\"event\":\"quota_exhausted_handover\",\"completed_utterance_seq\":1,\"remaining_quota_ms\":0,\"handover_units\":[{\"unit_id\":\"u_2\",\"utterance_kind\":\"SAME_LANG_VERBATIM\",\"text_sha256\":\"\(u2.textSha256)\",\"translated_tts_text\":null},{\"unit_id\":\"u_3\",\"utterance_kind\":\"CROSS_LANG_TRANSLATED\",\"text_sha256\":\"\(u3.textSha256)\",\"translated_tts_text\":\"第三段离线接力译文。\"}]}\n\n"

    let offlineSynth = MockLocalSpeechSynthesizer()
    let renderBackend = InMemoryAudioRenderBackend()
    let engine = makeTestEngine(
      postStore: postStore,
      keychain: keychain,
      cacheDirectory: dir.appendingPathComponent("cache"),
      streamTransport: MockStreamingTransport(attempts: [
        .stream(chunks: [Data(events.utf8)], dropAfterLastChunk: false, initialDelayMs: 0)
      ]),
      audioTransport: MockAudioPayloadTransport(payloadsByUrl: [
        "https://global-edge.reader.internal/h1.pcm": .success(pcm1)
      ]),
      renderBackend: renderBackend,
      localSynthesizer: offlineSynth
    )

    try await engine.startPlayback(postId: "post_handover", preferences: DirectorPreferences())

    // Cloud segment 1 completed cleanly, then gentle earcon played, then offline units u_2 and u_3 spoken
    let spoken = await offlineSynth.recordedUtterances
    XCTAssertEqual(
      spoken.map(\.text),
      [
        "第二段配额归零后由本机离线不断句续读的内容。",
        "第三段离线接力译文。",
      ])
    // The local lines follow the cloud audio on the same track; the fallback cue sits in the
    // first local lead-in instead of being played the moment the handover arrives.
    let playedEarcons = await renderBackend.playedEarcons()
    let cueLeadIns = await renderBackend.scheduledCueLeadIns()
    let cueStarts = await renderBackend.scheduledCueStartsMs()
    let speechCount = await renderBackend.scheduledSpeechBuffers().count
    let handoverState = await engine.currentState()
    XCTAssertFalse(playedEarcons.contains(.fallbackAlert))
    XCTAssertEqual(cueLeadIns, [.topicSwitch, .fallbackAlert])
    XCTAssertEqual(cueStarts.first, 0)
    XCTAssertEqual(cueStarts.last, 300)  // after the 200 ms lead-in and the 100 ms cloud clip
    XCTAssertEqual(speechCount, 3)
    XCTAssertEqual(
      handoverState,
      .playingLocalOfflineFallback(postId: "post_handover", reason: .midPostQuotaExhaustedHandover))
    // Played to the end: the session holds, and resuming starts the post again.
    await renderBackend.advancePlayheadForTesting(byMilliseconds: 10_000)
    guard case .paused(let pausedPost, _, _) = await engine.currentState() else {
      return XCTFail("expected paused at the end of the local reading")
    }
    XCTAssertEqual(pausedPost, "post_handover")
    let resume = await engine.togglePlayPause()
    XCTAssertEqual(resume, .restartRequired(postId: "post_handover"))
  }

  func testOfflineFallbackZeroUpvotesKeepsOrderFiltersJunkCapsThreeAndSkipsUntranslatedForeign()
    async throws
  {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_offline_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }

    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)

    // Foreign untranslated post without offline pack (MUST be skipped cleanly, never gibberish-spoken)
    let foreignPost = CanonicalPost(
      postId: "post_foreign_nopack",
      sourceUrl: "https://example.com/jp",
      sourceDomain: "example.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "ja-JP",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [
        CanonicalUnit(
          unitId: "u_jp_1", unitKind: .postBody, authorId: "op_jp", isAnonymous: false,
          parentId: nil, rawText: "日本語の未翻訳本文テキストです。"
        )
      ]
    )
    try await postStore.savePost(foreignPost, nowEpochMs: 1_000_000)

    // All-zero upvote Chinese post: must keep original order, drop junk (<4 graphemes / repeated), take first 3
    let zeroPost = CanonicalPost(
      postId: "post_zero_upvotes",
      sourceUrl: "https://example.com/zh",
      sourceDomain: "example.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [
        CanonicalUnit(
          unitId: "u_main", unitKind: .postBody, authorId: "op", isAnonymous: false, parentId: nil,
          upvotes: 0, rawText: "主帖核心问题描述与背景说明。"
        ),
        CanonicalUnit(
          unitId: "u_junk1", unitKind: .comment, authorId: "c0", isAnonymous: false, parentId: nil,
          upvotes: 0, rawText: "顶"
        ),
        CanonicalUnit(
          unitId: "u_junk2", unitKind: .comment, authorId: "c00", isAnonymous: false, parentId: nil,
          upvotes: 0, rawText: "哈哈哈哈哈哈哈哈"
        ),
        CanonicalUnit(
          unitId: "u_valid1", unitKind: .comment, authorId: "c1", isAnonymous: false, parentId: nil,
          upvotes: 0, rawText: "第一条有效实测反馈内容较充实。"
        ),
        CanonicalUnit(
          unitId: "u_valid2", unitKind: .comment, authorId: "c2", isAnonymous: false, parentId: nil,
          upvotes: 0, rawText: "第二条有效补充信息提供了具体型号。"
        ),
        CanonicalUnit(
          unitId: "u_valid3", unitKind: .comment, authorId: "c3", isAnonymous: false, parentId: nil,
          upvotes: 0, rawText: "第三条有效观点给出了不同场景对比。"
        ),
        CanonicalUnit(
          unitId: "u_valid4", unitKind: .comment, authorId: "c4", isAnonymous: false, parentId: nil,
          upvotes: 0, rawText: "第四条虽然有效但应被截断在第3条之外。"
        ),
      ]
    )
    try await postStore.savePost(zeroPost, nowEpochMs: 1_000_100)

    let offlineSynth = MockLocalSpeechSynthesizer()
    let offlineTranslator = MockLocalTextTranslator(supportedPairs: [])
    let renderBackend = InMemoryAudioRenderBackend()

    let engine = makeTestEngine(
      postStore: postStore,
      keychain: keychain,
      cacheDirectory: dir.appendingPathComponent("cache"),
      streamTransport: MockStreamingTransport(attempts: []),
      audioTransport: MockAudioPayloadTransport(payloadsByUrl: [:]),
      renderBackend: renderBackend,
      networkMonitor: FixedNetworkStatusMonitor(connected: false),
      localSynthesizer: offlineSynth,
      localTranslator: offlineTranslator
    )
    await engine.enqueueLocalCandidatePosts(["post_foreign_nopack", "post_zero_upvotes"])

    try await engine.startPlayback(
      postId: "post_foreign_nopack", preferences: DirectorPreferences())

    let spokenTexts = await offlineSynth.recordedUtterances.map(\.text)
    XCTAssertFalse(spokenTexts.contains(where: { $0.contains("日本語") }))
    XCTAssertEqual(
      spokenTexts,
      [
        "当前帖为未译外语内容且离线翻译不可用，已自动跳过。",
        "主帖核心问题描述与背景说明。",
        "第一条有效实测反馈内容较充实。",
        "第二条有效补充信息提供了具体型号。",
        "第三条有效观点给出了不同场景对比。",
      ]
    )
    let readingState = await engine.currentState()
    XCTAssertEqual(
      readingState,
      .playingLocalOfflineFallback(postId: "post_zero_upvotes", reason: .clientNetworkDisconnected))
    // Reading finished: paused, and the lock screen no longer extrapolates progress.
    await renderBackend.advancePlayheadForTesting(byMilliseconds: 30_000)
    guard case .paused(let pausedPost, _, _) = await engine.currentState() else {
      return XCTFail("expected paused at the end of the local reading")
    }
    XCTAssertEqual(pausedPost, "post_zero_upvotes")
  }

  func testRemoteCommandTripleClickBranchingAndBookmarkConfirmation() async throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_remote_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }

    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)
    let unit1 = CanonicalUnit(
      unitId: "u_ch1", unitKind: .postBody, authorId: "op", isAnonymous: false, parentId: nil,
      rawText: "第一章正文内容"
    )
    let unit2 = CanonicalUnit(
      unitId: "u_ch2", unitKind: .comment, authorId: "c1", isAnonymous: false, parentId: nil,
      rawText: "第二章评论内容"
    )
    let post = CanonicalPost(
      postId: "post_remote",
      sourceUrl: "https://example.com/r",
      sourceDomain: "example.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [unit1, unit2]
    )
    try await postStore.savePost(post, nowEpochMs: 1_763_600_000_000)

    let pcm = PcmAudioCodec.encodePcmFloat32(
      PcmAudioBuffer(
        samples: Array(repeating: 0.05, count: 48_000), sampleRateHz: 48_000, channelCount: 1)
    )
    let sha = SHA256.hash(data: pcm).map { String(format: "%02x", $0) }.joined()
    let events =
      "data: {\"event\":\"session_meta\",\"ephemeral_task_id\":\"tsk_rm_01\",\"detected_source_lang\":\"zh-CN\",\"effective_target_lang\":\"zh-CN\",\"need_translation\":false,\"effective_cache_domain\":\"PUBLIC\",\"compliance_flags\":{\"ai_generated_disclosure\":true,\"deep_synthesis_watermark\":false},\"override_rejected_reason\":null}\n\n"
      + "data: {\"event\":\"chapter_open\",\"chapter_id\":\"ch_01\",\"chapter_index\":0,\"title\":\"主贴概览\",\"earcon_cue\":\"TOPIC_SWITCH\"}\n\n"
      + "data: {\"event\":\"utterance_ready\",\"utterance_seq\":1,\"utterance_id\":\"utt_1\",\"chapter_id\":\"ch_01\",\"utterance_kind\":\"SAME_LANG_VERBATIM\",\"unit_id\":\"u_ch1\",\"text_sha256\":\"\(unit1.textSha256)\",\"voice_slot\":\"OP_DEDICATED\",\"emotion\":\"NEUTRAL\",\"pause_before_ms\":200,\"audio_descriptor\":{\"stream_url\":\"https://global-edge.reader.internal/r1.pcm\",\"duration_ms\":20000,\"audio_sha256\":\"\(sha)\"}}\n\n"
      + "data: {\"event\":\"chapter_open\",\"chapter_id\":\"ch_02\",\"chapter_index\":1,\"title\":\"网友热议\",\"earcon_cue\":\"TOPIC_SWITCH\"}\n\n"
      + "data: {\"event\":\"utterance_ready\",\"utterance_seq\":2,\"utterance_id\":\"utt_2\",\"chapter_id\":\"ch_02\",\"utterance_kind\":\"SAME_LANG_VERBATIM\",\"unit_id\":\"u_ch2\",\"text_sha256\":\"\(unit2.textSha256)\",\"voice_slot\":\"NETIZEN_SLOT_0\",\"emotion\":\"NEUTRAL\",\"pause_before_ms\":200,\"audio_descriptor\":{\"stream_url\":\"https://global-edge.reader.internal/r2.pcm\",\"duration_ms\":25000,\"audio_sha256\":\"\(sha)\"}}\n\n"

    let renderBackend = InMemoryAudioRenderBackend()
    let nowPlayingPublisher = SpyNowPlayingPublisher()
    let engine = makeTestEngine(
      postStore: postStore,
      keychain: keychain,
      cacheDirectory: dir.appendingPathComponent("cache"),
      streamTransport: MockStreamingTransport(attempts: [
        .stream(chunks: [Data(events.utf8)], dropAfterLastChunk: false, initialDelayMs: 0)
      ]),
      audioTransport: MockAudioPayloadTransport(payloadsByUrl: [
        "https://global-edge.reader.internal/r1.pcm": .success(pcm),
        "https://global-edge.reader.internal/r2.pcm": .success(pcm),
      ]),
      renderBackend: renderBackend,
      nowPlayingPublisher: nowPlayingPublisher
    )

    try await engine.startPlayback(postId: "post_remote", preferences: DirectorPreferences())
    let router = RemoteCommandRouter(engine: engine)

    // Single click pause & resume
    await router.handleSingleClickToggle()
    let pausedState = await engine.currentState()
    XCTAssertEqual(pausedState, .paused(postId: "post_remote", chapterId: "ch_01", elapsedMs: 0))
    await router.handleSingleClickToggle()
    let resumedState = await engine.currentState()
    XCTAssertEqual(
      resumedState,
      .playingCloudPrimary(postId: "post_remote", chapterId: "ch_01", elapsedMs: 0)
    )

    // Track (from the decoded 1 s clips, not the declared durations): silence 0-200 ms,
    // utt_1 200-1200, ch_02 opens at 1200, silence 1200-1400, utt_2 1400-2400. Positions are
    // post-absolute; SDD §7.2 measures the previous-chapter guard inside the current chapter.

    // Double click -> next chapter (ch_02) start + topicSwitch earcon; the audio really moves.
    await router.handleDoubleClickNextChapter()
    let nextState = await engine.currentState()
    XCTAssertEqual(
      nextState,
      .playingCloudPrimary(postId: "post_remote", chapterId: "ch_02", elapsedMs: 1_200)
    )
    let positionAfterNext = await renderBackend.transportSnapshot().positionMs
    XCTAssertEqual(positionAfterNext, 1_200)
    // The topic-switch cue sits at each chapter start on the track, so landing there plays it.
    let cueStartsMs = await renderBackend.scheduledCueStartsMs()
    XCTAssertEqual(cueStartsMs, [0, 1_200])

    // Triple click 800 ms into ch_02 (> guard) -> rewind inside ch_02, never before its start
    await renderBackend.advancePlayheadForTesting(byMilliseconds: 800)
    await router.handleTripleClickPreviousOrRewind(prevGuardSec: 0.5, rewindStepSec: 0.5)
    let rewoundState = await engine.currentState()
    XCTAssertEqual(
      rewoundState,
      .playingCloudPrimary(postId: "post_remote", chapterId: "ch_02", elapsedMs: 1_500)
    )

    // Triple click 300 ms into ch_02 (<= guard) -> previous chapter (ch_01) start
    await router.handleTripleClickPreviousOrRewind(prevGuardSec: 0.5, rewindStepSec: 0.5)
    let prevState = await engine.currentState()
    XCTAssertEqual(
      prevState,
      .playingCloudPrimary(postId: "post_remote", chapterId: "ch_01", elapsedMs: 0)
    )

    // Bookmark command -> writes encrypted bookmark + plays confirmation earcon
    try await router.handleBookmarkCommand(nowEpochMs: 1_763_600_999_000)
    let bookmarks = try await engine.bookmarksForPost(postId: "post_remote")
    XCTAssertEqual(bookmarks.count, 1)
    XCTAssertEqual(bookmarks[0].chapterId, "ch_01")
    XCTAssertEqual(bookmarks[0].unitId, "u_ch1")
    let earconsAfterBookmark = await renderBackend.playedEarcons()
    XCTAssertTrue(earconsAfterBookmark.contains(.bookmarkConfirm))
  }

  func testLockScreenPrivacyGuardRedactsAllSensitiveMetadataWhenEnabled() async {
    let publisher = SpyNowPlayingPublisher()
    let guardService = LockScreenPrivacyGuard(publisher: publisher)

    let sensitive = SensitiveNowPlayingSource(
      postId: "p_priv_99",
      postTitle: "某大厂真实内部薪资架构讨论",
      authorLabel: "匿名作者A",
      chapterTitle: "真实加班实录",
      subtitleSnippet: "实测每晚九点下班",
      hasArtwork: true,
      elapsedSec: 12.0,
      durationSec: 180.0,
      playbackRate: 1.0
    )

    await guardService.publish(source: sensitive, isPrivacyEnabled: false)
    let publicMeta = await publisher.latestMetadata
    XCTAssertEqual(publicMeta?.title, "某大厂真实内部薪资架构讨论")
    XCTAssertEqual(publicMeta?.artist, "匿名作者A")
    XCTAssertEqual(publicMeta?.chapterTitle, "真实加班实录")
    XCTAssertEqual(publicMeta?.hasArtwork, true)

    await guardService.publish(source: sensitive, isPrivacyEnabled: true)
    let redactedMeta = await publisher.latestMetadata
    XCTAssertEqual(redactedMeta?.title, "私密收听中")
    XCTAssertNil(redactedMeta?.artist)
    XCTAssertNil(redactedMeta?.chapterTitle)
    XCTAssertNil(redactedMeta?.subtitleSnippet)
    XCTAssertEqual(redactedMeta?.hasArtwork, false)
    XCTAssertFalse(
      LockScreenPrivacyGuard.shouldRenderTranscriptCards(
        isAppForeground: false, isDeviceUnlocked: true)
    )
    XCTAssertFalse(
      LockScreenPrivacyGuard.shouldRenderTranscriptCards(
        isAppForeground: true, isDeviceUnlocked: false)
    )
    XCTAssertTrue(
      LockScreenPrivacyGuard.shouldRenderTranscriptCards(
        isAppForeground: true, isDeviceUnlocked: true)
    )
  }
}
