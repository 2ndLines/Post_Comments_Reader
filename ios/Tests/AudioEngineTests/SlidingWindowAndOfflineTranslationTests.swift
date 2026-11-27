import CryptoKit
import Foundation
import SharedKit
import Testing
import Translation

@testable import PostCommentsReader

struct SlidingWindowAndOfflineTranslationTests {
  @Test
  func convergedWireContractsDecodeAndPreserveLegacyCompatibility() throws {
    var parser = SseFrameParser()
    let unitSha = String(repeating: "a", count: 64)
    let srvSha = String(repeating: "b", count: 64)
    let audSha = String(repeating: "c", count: 64)
    let streamText =
      sseFrame(
        """
        {"event":"session_meta","ephemeral_task_id":"tsk_conv_01","controller_epoch":2,"demand_revision":1,"detected_source_lang":"en-US","effective_target_lang":"zh-CN","need_translation":true,"effective_cache_domain":"PUBLIC","ai_generated_disclosure":true,"deep_synthesis_watermark":false,"override_rejected_reason":null}
        """)
      + sseFrame(
        """
        {"event":"utterance_ready","utterance_seq":1,"utterance_id":"utt_1","chapter_id":"ch_01","utterance_kind":"CROSS_LANG_TRANSLATED","unit_id":"u_1","text_sha256":"\(unitSha)","server_text_sha256":"\(srvSha)","audio_sha256":"\(audSha)","translated_tts_text":"译文一","host_text":null,"voice_slot":"OP_DEDICATED","emotion":"NEUTRAL","pause_before_ms":200,"audio_descriptor":{"stream_url":"https://global-edge.reader.internal/a1.pcm","audio_duration_ms":4200,"audio_bytes":403200,"audio_sha256":"\(audSha)","audio_codec_profile":"pcm_f32le_48k_mono"}}
        """)
      + sseFrame(
        """
        {"event":"metering_checkpoint","remaining_mc":88000,"delta_mc":4200,"billed_duration_ms":4200,"stage":"tts"}
        """)
      + sseFrame(
        """
        {"event":"window_paused","resume_cursor":{"ephemeral_task_id":"tsk_conv_01","last_ack_utterance_seq":1,"controller_epoch":2,"demand_revision":1},"controller_epoch":2,"demand_revision":1,"buffered_audio_sec":12,"emitted_utterance_count":1,"remaining_utterance_count":3}
        """)
      + sseFrame(
        """
        {"event":"quota_exhausted_handover","completed_utterance_seq":1,"remaining_mc":0,"controller_epoch":2,"demand_revision":1,"handover_units":[{"unit_id":"u_2","utterance_kind":"CROSS_LANG_TRANSLATED","text_sha256":"\(unitSha)","translated_tts_text":null}]}
        """)

    let events = try parser.feed(Data(streamText.utf8))
    #expect(events.count == 5)

    guard case .utteranceReady(let utt) = events[1] else {
      Issue.record("Expected utterance_ready event")
      return
    }
    #expect(utt.serverTextSha256 == srvSha)
    #expect(utt.audioDescriptor.durationMs == 4_200)
    #expect(utt.audioDescriptor.audioDurationMs == 4_200)
    #expect(utt.audioDescriptor.audioBytes == 403_200)

    guard case .meteringCheckpoint(let ckpt) = events[2] else {
      Issue.record("Expected metering_checkpoint event")
      return
    }
    #expect(ckpt.remainingMc == 88_000)
    #expect(ckpt.deltaMc == 4_200)
    #expect(ckpt.billedDurationMs == 4_200)
    #expect(ckpt.billedStandardDurationMs == 4_200)
    #expect(ckpt.remainingQuotaMs == 88_000)

    guard case .windowPaused(let paused) = events[3] else {
      Issue.record("Expected window_paused event")
      return
    }
    #expect(paused.controllerEpoch == 2)
    #expect(paused.demandRevision == 1)
    #expect(paused.bufferedAudioSec == 12)
    #expect(paused.emittedUtteranceCount == 1)
    #expect(paused.remainingUtteranceCount == 3)
    #expect(paused.resumeCursor.lastAckUtteranceSeq == 1)

    guard case .quotaExhaustedHandover(let handover) = events[4] else {
      Issue.record("Expected quota_exhausted_handover event")
      return
    }
    #expect(handover.remainingMc == 0)
    #expect(handover.remainingQuotaMs == 0)
    #expect(handover.controllerEpoch == 2)

    let legacyCursorData = Data(
      "{\"ephemeral_task_id\":\"tsk_legacy\",\"last_ack_utterance_seq\":4}".utf8)
    let legacyCursor = try JSONDecoder().decode(ResumeCursorWire.self, from: legacyCursorData)
    #expect(legacyCursor.controllerEpoch == 1)
    #expect(legacyCursor.demandRevision == 1)
  }

  @Test
  func slidingWindowLowWaterContinuationFiresResumeCursorAndDeduplicatesUtterances() async throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_sw_low_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }

    let fixture = try await SlidingWindowFixture.make(
      directory: dir,
      config: AudioRuntimeConfig(
        audioPreloadBufferSec: 15.0,
        lowWaterBufferSec: 8.0,
        pauseAbortTimeoutSec: 20.0
      )
    )
    let clip6s = fixture.makeEncodedClip(durationSec: 6, amplitude: 0.05)
    await fixture.audioTransport.register(url: SlidingWindowFixture.url(1), data: clip6s.data)
    await fixture.audioTransport.register(url: SlidingWindowFixture.url(2), data: clip6s.data)
    await fixture.audioTransport.register(url: SlidingWindowFixture.url(3), data: clip6s.data)
    await fixture.audioTransport.register(url: SlidingWindowFixture.url(4), data: clip6s.data)

    let window1 =
      SlidingWindowFixture.sessionMeta(taskId: "tsk_win_low_01", epoch: 3, revision: 1)
      + SlidingWindowFixture.chapterOpen()
      + fixture.utterance(seq: 1, durationMs: 6_000, audioSha: clip6s.sha256)
      + fixture.utterance(seq: 2, durationMs: 6_000, audioSha: clip6s.sha256)
      + SlidingWindowFixture.windowPaused(
        taskId: "tsk_win_low_01", lastSeq: 2, epoch: 3, revision: 1, bufferedSec: 12,
        emitted: 2, remaining: 2)

    let window2 =
      // Server replays seq 2 before 3 and 4; client must deduplicate seq 2.
      fixture.utterance(seq: 2, durationMs: 6_000, audioSha: clip6s.sha256)
      + fixture.utterance(seq: 3, durationMs: 6_000, audioSha: clip6s.sha256)
      + fixture.utterance(seq: 4, durationMs: 6_000, audioSha: clip6s.sha256)
      + SlidingWindowFixture.windowPaused(
        taskId: "tsk_win_low_01", lastSeq: 4, epoch: 3, revision: 2, bufferedSec: 12,
        emitted: 2, remaining: 0)

    await fixture.streamTransport.enqueue(.immediate(window1))
    await fixture.streamTransport.enqueue(.immediate(window2))

    try await fixture.engine.startPlayback(
      postId: fixture.post.postId, preferences: DirectorPreferences())

    // 12s buffered > 8s low-water: window 2 must NOT have been requested yet.
    #expect(await fixture.streamTransport.capturedBodies.count == 1)
    #expect(await fixture.scheduledUtteranceIds() == ["utt_1", "utt_2"])

    // Advance 3s -> 9s remaining (> 8s low-water): still no continuation request.
    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 3_000)
    _ = await fixture.engine.currentState()
    #expect(await fixture.streamTransport.capturedBodies.count == 1)

    // Advance another 1.5s -> 7.5s remaining (<= 8.0s low-water): triggers continuation!
    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 1_500)
    _ = await fixture.engine.currentState()
    await fixture.engine.waitForSlidingWindowContinuation()

    let bodies = await fixture.streamTransport.capturedBodies
    #expect(bodies.count == 2)
    let secondReq = try JSONDecoder().decode(RecordedOrchestrateBody.self, from: bodies[1])
    let cursor = try #require(secondReq.resumeCursor)
    #expect(cursor.ephemeralTaskId == "tsk_win_low_01")
    #expect(cursor.lastAckUtteranceSeq == 2)
    #expect(cursor.controllerEpoch == 3)
    #expect(cursor.demandRevision == 2)

    // Advance playhead so preload window decodes utt_3 and utt_4; verify zero duplication.
    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 8_000)
    _ = await fixture.engine.currentState()
    #expect(await fixture.scheduledUtteranceIds() == ["utt_1", "utt_2", "utt_3", "utt_4"])
  }

  @Test
  func pauseTimeoutActivelyAbortsInFlightStreamAndResumesContinuationFromCursor() async throws {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_sw_pause_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }

    let fixture = try await SlidingWindowFixture.make(
      directory: dir,
      config: AudioRuntimeConfig(
        audioPreloadBufferSec: 16.0,
        lowWaterBufferSec: 8.0,
        pauseAbortTimeoutSec: 20.0
      )
    )
    let clip6s = fixture.makeEncodedClip(durationSec: 6, amplitude: 0.05)
    await fixture.audioTransport.register(url: SlidingWindowFixture.url(1), data: clip6s.data)
    await fixture.audioTransport.register(url: SlidingWindowFixture.url(2), data: clip6s.data)
    await fixture.audioTransport.register(url: SlidingWindowFixture.url(3), data: clip6s.data)

    let inFlightHead =
      SlidingWindowFixture.sessionMeta(taskId: "tsk_pause_abort_01", epoch: 4, revision: 1)
      + SlidingWindowFixture.chapterOpen()
      + fixture.utterance(seq: 1, durationMs: 6_000, audioSha: clip6s.sha256)
      + fixture.utterance(seq: 2, durationMs: 6_000, audioSha: clip6s.sha256)
    let resumedTail =
      fixture.utterance(seq: 3, durationMs: 6_000, audioSha: clip6s.sha256)

    await fixture.streamTransport.enqueue(.holdOpenAfter(inFlightHead))
    await fixture.streamTransport.enqueue(.immediate(resumedTail))

    let playbackTask = Task {
      try await fixture.engine.startPlayback(
        postId: fixture.post.postId, preferences: DirectorPreferences())
    }
    let bufferedInitial = await fixture.waitUntilScheduledCount(atLeast: 2)
    #expect(bufferedInitial)
    #expect(await fixture.streamTransport.activeStreamCount == 1)

    await fixture.engine.pausePlayback()
    await fixture.clock.waitUntilSleeperRegistered(durationMs: 20_000)

    // At 19s (< 20s pauseAbortTimeoutSec), stream must still be open.
    await fixture.clock.advance(byMs: 19_000)
    try await Task.sleep(nanoseconds: 15_000_000)
    #expect(await fixture.engine.pauseAbortedStreamCount == 0)
    #expect(await fixture.streamTransport.activeStreamCount == 1)

    // Crossing 20s pauseAbortTimeoutSec actively cancels the in-flight SSE stream.
    await fixture.clock.advance(byMs: 1_000)
    _ = try await playbackTask.value
    let streamCancelled = await fixture.streamTransport.waitUntilCancelledCount(atLeast: 1)
    #expect(streamCancelled)
    #expect(await fixture.engine.pauseAbortedStreamCount == 1)
    #expect(await fixture.streamTransport.activeStreamCount == 0)
    // Buffered audio (12s: utt_1 + utt_2) remains intact while paused.
    #expect(await fixture.scheduledUtteranceIds() == ["utt_1", "utt_2"])

    // Resume playback: plays buffered audio first (12s > 8s low-water).
    await fixture.engine.resumePlayback()
    #expect(await fixture.streamTransport.capturedBodies.count == 1)

    // Once buffered audio drains to <= 8s (12s - 5s = 7s), continuation opens via resume_cursor.
    await fixture.backend.advancePlayheadForTesting(byMilliseconds: 5_000)
    _ = await fixture.engine.currentState()
    await fixture.engine.waitForSlidingWindowContinuation()

    let bodies = await fixture.streamTransport.capturedBodies
    #expect(bodies.count == 2)
    let resumeReq = try JSONDecoder().decode(RecordedOrchestrateBody.self, from: bodies[1])
    let cursor = try #require(resumeReq.resumeCursor)
    #expect(cursor.ephemeralTaskId == "tsk_pause_abort_01")
    #expect(cursor.lastAckUtteranceSeq == 2)
    #expect(cursor.controllerEpoch == 4)
    #expect(cursor.demandRevision == 2)
    #expect(await fixture.scheduledUtteranceIds() == ["utt_1", "utt_2", "utt_3"])
  }

  @Test
  func midPostQuotaHandoverTranslatesForeignUnitsAndMixesLocalPcmWithAgcAndPeakLimiter()
    async throws
  {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_sw_handover_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }

    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: keychain)
    let u1 = CanonicalUnit(
      unitId: "u_en_1", unitKind: .postBody, authorId: "op", isAnonymous: false, parentId: nil,
      rawText: "First paragraph delivered by cloud TTS before millicredits run out.")
    let u2 = CanonicalUnit(
      unitId: "u_en_2", unitKind: .comment, authorId: "c1", isAnonymous: false, parentId: nil,
      rawText: "Second English comment handed over untranslated at zero millicredits.")
    let u3 = CanonicalUnit(
      unitId: "u_en_3", unitKind: .comment, authorId: "c2", isAnonymous: false, parentId: nil,
      rawText: "Third English comment also translated offline on iOS eighteen.")
    let post = CanonicalPost(
      postId: "post_en_handover",
      sourceUrl: "https://example.com/en_ho",
      sourceDomain: "example.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "en-US",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [u1, u2, u3]
    )
    try await postStore.savePost(post, nowEpochMs: 1_763_600_000_000)

    let cloudPcm = PcmAudioCodec.encodePcmFloat32(
      PcmAudioBuffer(
        samples: Array(repeating: 0.05, count: 24_000), sampleRateHz: 48_000, channelCount: 1))
    let cloudSha = SHA256.hash(data: cloudPcm).map { String(format: "%02x", $0) }.joined()
    let srvSha = String(repeating: "d", count: 64)

    let sse =
      sseFrame(
        """
        {"event":"session_meta","ephemeral_task_id":"tsk_ho_mc_0","controller_epoch":2,"demand_revision":1,"detected_source_lang":"en-US","effective_target_lang":"zh-CN","need_translation":true,"effective_cache_domain":"PUBLIC","ai_generated_disclosure":true,"deep_synthesis_watermark":false,"override_rejected_reason":null}
        """)
      + sseFrame(
        """
        {"event":"chapter_open","chapter_id":"ch_01","chapter_index":0,"title":"主楼","earcon_cue":"TOPIC_SWITCH"}
        """)
      + sseFrame(
        """
        {"event":"utterance_ready","utterance_seq":1,"utterance_id":"utt_cloud_1","chapter_id":"ch_01","utterance_kind":"CROSS_LANG_TRANSLATED","unit_id":"u_en_1","text_sha256":"\(u1.textSha256)","server_text_sha256":"\(srvSha)","audio_sha256":"\(cloudSha)","translated_tts_text":"第一段云端译文。","host_text":null,"voice_slot":"OP_DEDICATED","emotion":"NEUTRAL","pause_before_ms":200,"audio_descriptor":{"stream_url":"https://global-edge.reader.internal/ho1.pcm","audio_duration_ms":500,"audio_bytes":96000,"audio_sha256":"\(cloudSha)","audio_codec_profile":"pcm_f32le_48k_mono"}}
        """)
      + sseFrame(
        """
        {"event":"metering_checkpoint","remaining_mc":0,"delta_mc":500,"billed_duration_ms":500,"stage":"tts"}
        """)
      + sseFrame(
        """
        {"event":"quota_exhausted_handover","completed_utterance_seq":1,"remaining_mc":0,"controller_epoch":2,"demand_revision":1,"handover_units":[{"unit_id":"u_en_2","utterance_kind":"CROSS_LANG_TRANSLATED","text_sha256":"\(u2.textSha256)","translated_tts_text":null},{"unit_id":"u_en_3","utterance_kind":"CROSS_LANG_TRANSLATED","text_sha256":"\(u3.textSha256)","translated_tts_text":null}]}
        """)

    let translationLog = TranslationCallRecorder()
    let executor = OfflineTranslationExecutor(
      isLanguagePairInstalled: { source, target in
        source.languageCode?.identifier == "en" && target.languageCode?.identifier == "zh"
      },
      translate: { text, source, target in
        await translationLog.record(
          text: text,
          pair: "\(source.languageCode?.identifier ?? "")->\(target.languageCode?.identifier ?? "")"
        )
        return "离线译文：\(text)"
      }
    )
    let systemTranslator = SystemLocalTextTranslator(fallbackExecutor: executor)
    let hotLocalSynth = HotSineLocalSpeechSynthesizer(amplitude: 0.92, sampleRateHz: 22_050)
    let backend = InMemoryAudioRenderBackend()
    let streamTransport = ScriptedSlidingWindowTransport()
    await streamTransport.enqueue(.immediate(sse))
    let audioTransport = MutableAudioPayloadTransport()
    await audioTransport.register(
      url: "https://global-edge.reader.internal/ho1.pcm", data: cloudPcm)

    let engine = SlidingWindowFixture.buildEngine(
      postStore: postStore,
      keychain: keychain,
      cacheDirectory: dir.appendingPathComponent("cache"),
      streamTransport: streamTransport,
      audioTransport: audioTransport,
      backend: backend,
      clock: ControllableAudioClock(initialEpochMs: 1_763_600_000_000),
      config: AudioRuntimeConfig(),
      localSynthesizer: hotLocalSynth,
      localTranslator: systemTranslator
    )

    try await engine.startPlayback(postId: "post_en_handover", preferences: DirectorPreferences())

    let metrics = await engine.metricsSnapshot()
    #expect(metrics.remainingQuotaMs == 0)
    #expect(
      await engine.currentState()
        == .playingLocalOfflineFallback(
          postId: "post_en_handover", reason: .midPostQuotaExhaustedHandover)
    )

    let translatedRecords = await translationLog.records
    #expect(translatedRecords.map(\.text) == [u2.cleanText, u3.cleanText])
    #expect(translatedRecords.allSatisfy { $0.pair == "en->zh" })

    let spokenRecords = await hotLocalSynth.recordedUtterances
    #expect(
      spokenRecords
        == [
          SpokenRecord(text: "离线译文：\(u2.cleanText)", languageCode: "zh-CN"),
          SpokenRecord(text: "离线译文：\(u3.cleanText)", languageCode: "zh-CN"),
        ]
    )

    let scheduled = await backend.scheduledSpeechBuffers()
    #expect(scheduled.map(\.utteranceId) == ["utt_cloud_1", "u_en_2", "u_en_3"])
    #expect(await backend.scheduledCueLeadIns() == [.topicSwitch, .fallbackAlert])

    // Verify local speech buffers passed through 48 kHz normalization + -16 LUFS AGC + -1 dBTP limiter.
    for entry in scheduled.dropFirst() {
      #expect(entry.buffer.sampleRateHz == 48_000)
      let fullMetrics = AudioLoudnessMeter.measure(buffer: entry.buffer)
      #expect(fullMetrics.truePeakDbtp <= -1.0 + 0.01)
      let tailSamples = Array(entry.buffer.samples.suffix(48_000))
      let tailBuffer = PcmAudioBuffer(samples: tailSamples, sampleRateHz: 48_000, channelCount: 1)
      let tailMetrics = AudioLoudnessMeter.measure(buffer: tailBuffer)
      #expect(abs(tailMetrics.integratedLufs - (-16.0)) <= 1.5)
    }
  }
}

// MARK: - Deterministic Helpers & Mocks

private func sseFrame(_ json: String) -> String {
  "data: \(json.trimmingCharacters(in: .whitespacesAndNewlines))\n\n"
}

private struct RecordedOrchestrateBody: Decodable {
  let controllerEpoch: Int?
  let demandRevision: Int?
  let resumeCursor: ResumeCursorWire?

  enum CodingKeys: String, CodingKey {
    case controllerEpoch = "controller_epoch"
    case demandRevision = "demand_revision"
    case resumeCursor = "resume_cursor"
  }
}

private actor TranslationCallRecorder {
  struct Entry: Sendable, Equatable {
    let text: String
    let pair: String
  }
  private(set) var records: [Entry] = []

  func record(text: String, pair: String) {
    records.append(Entry(text: text, pair: pair))
  }
}

/// Synthesizes a 1.5 s hot 1 kHz sine wave at 22.05 kHz (matching `AVSpeechSynthesizer.write`
/// raw rate before mixer AGC + true-peak limiting).
private actor HotSineLocalSpeechSynthesizer: LocalSpeechSynthesizing {
  private let amplitude: Float
  private let sampleRateHz: Int
  private(set) var recordedUtterances: [SpokenRecord] = []

  init(amplitude: Float, sampleRateHz: Int) {
    self.amplitude = amplitude
    self.sampleRateHz = sampleRateHz
  }

  func synthesize(text: String, languageCode: String) async throws -> PcmAudioBuffer {
    recordedUtterances.append(SpokenRecord(text: text, languageCode: languageCode))
    let totalFrames = Int(Double(sampleRateHz) * 1.5)
    let samples = (0..<totalFrames).map { idx -> Float in
      amplitude * sin(2.0 * .pi * 1_000.0 * Float(idx) / Float(sampleRateHz))
    }
    return PcmAudioBuffer(samples: samples, sampleRateHz: sampleRateHz, channelCount: 1)
  }

  func cancelSynthesis() async {}
}

private actor ControllableAudioClock: AudioClock {
  private struct Sleeper {
    let id: UUID
    let wakeEpochMs: Int64
    let requestedDurationMs: Int
    let continuation: CheckedContinuation<Void, Error>
  }

  private var currentEpochMs: Int64
  private var sleepers: [Sleeper] = []

  init(initialEpochMs: Int64) {
    self.currentEpochMs = initialEpochMs
  }

  func nowEpochMs() -> Int64 { currentEpochMs }

  func sleepMs(_ durationMs: Int) async throws {
    guard durationMs > 0 else { return }
    try Task.checkCancellation()
    let id = UUID()
    let wakeAt = currentEpochMs + Int64(durationMs)
    try await withTaskCancellationHandler {
      try await self.enqueueSleeper(id: id, wakeAt: wakeAt, durationMs: durationMs)
    } onCancel: {
      Task { await self.cancelSleeper(id: id) }
    }
  }

  private func enqueueSleeper(id: UUID, wakeAt: Int64, durationMs: Int) async throws {
    try await withCheckedThrowingContinuation {
      (continuation: CheckedContinuation<Void, Error>) in
      if Task.isCancelled {
        continuation.resume(throwing: CancellationError())
        return
      }
      sleepers.append(
        Sleeper(
          id: id, wakeEpochMs: wakeAt, requestedDurationMs: durationMs,
          continuation: continuation))
    }
  }

  func advance(byMs deltaMs: Int64) {
    currentEpochMs += max(0, deltaMs)
    let due = sleepers.filter { $0.wakeEpochMs <= currentEpochMs }
    sleepers.removeAll { $0.wakeEpochMs <= currentEpochMs }
    for item in due {
      item.continuation.resume()
    }
  }

  func waitUntilSleeperRegistered(durationMs: Int) async {
    for _ in 0..<200 {
      if sleepers.contains(where: { $0.requestedDurationMs == durationMs }) { return }
      try? await Task.sleep(nanoseconds: 5_000_000)
    }
  }

  private func cancelSleeper(id: UUID) {
    guard let idx = sleepers.firstIndex(where: { $0.id == id }) else { return }
    let removed = sleepers.remove(at: idx)
    removed.continuation.resume(throwing: CancellationError())
  }
}

private enum ScriptedSseResponse: Sendable {
  case immediate(String)
  case holdOpenAfter(String)
}

private actor ScriptedSlidingWindowTransport: StreamingHttpTransport {
  private var scriptedResponses: [ScriptedSseResponse] = []
  private(set) var capturedBodies: [Data] = []
  private(set) var activeStreamCount = 0
  private(set) var cancelledStreamCount = 0

  func enqueue(_ response: ScriptedSseResponse) {
    scriptedResponses.append(response)
  }

  func fetchData(url: URL, method: String, headers: [String: String], body: Data?) async throws
    -> (statusCode: Int, data: Data)
  {
    (404, Data())
  }

  func openSseStream(url: URL, headers: [String: String], body: Data)
    -> AsyncThrowingStream<Data, Error>
  {
    capturedBodies.append(body)
    let mode =
      scriptedResponses.isEmpty ? .immediate("") : scriptedResponses.removeFirst()
    if case .holdOpenAfter = mode {
      activeStreamCount += 1
    }

    return AsyncThrowingStream { continuation in
      switch mode {
      case .immediate(let payload):
        if !payload.isEmpty {
          continuation.yield(Data(payload.utf8))
        }
        continuation.finish()
      case .holdOpenAfter(let headPayload):
        if !headPayload.isEmpty {
          continuation.yield(Data(headPayload.utf8))
        }
        continuation.onTermination = { termination in
          let cancelled: Bool
          if case .cancelled = termination { cancelled = true } else { cancelled = false }
          Task { await self.recordClosed(wasCancelled: cancelled) }
        }
      }
    }
  }

  func waitUntilCancelledCount(atLeast target: Int) async -> Bool {
    for _ in 0..<200 {
      if cancelledStreamCount >= target { return true }
      try? await Task.sleep(nanoseconds: 5_000_000)
    }
    return cancelledStreamCount >= target
  }

  private func recordClosed(wasCancelled: Bool) {
    activeStreamCount = max(0, activeStreamCount - 1)
    if wasCancelled {
      cancelledStreamCount += 1
    }
  }
}

private actor MutableAudioPayloadTransport: AudioDataTransport {
  private var payloads: [String: Data] = [:]

  func register(url: String, data: Data) {
    payloads[url] = data
  }

  func downloadAudio(url: URL) async throws -> Data {
    guard let bytes = payloads[url.absoluteString] else {
      throw AudioEngineError.audioDownloadFailed(reason: "Missing mock payload")
    }
    return bytes
  }
}

private struct SlidingWindowFixture {
  let post: CanonicalPost
  let engine: PlaybackEngine
  let backend: InMemoryAudioRenderBackend
  let streamTransport: ScriptedSlidingWindowTransport
  let audioTransport: MutableAudioPayloadTransport
  let clock: ControllableAudioClock

  static func url(_ seq: Int) -> String {
    "https://global-edge.reader.internal/sw_\(seq).pcm"
  }

  static func sessionMeta(taskId: String, epoch: Int, revision: Int) -> String {
    sseFrame(
      """
      {"event":"session_meta","ephemeral_task_id":"\(taskId)","controller_epoch":\(epoch),"demand_revision":\(revision),"detected_source_lang":"zh-CN","effective_target_lang":"zh-CN","need_translation":false,"effective_cache_domain":"PUBLIC","ai_generated_disclosure":true,"deep_synthesis_watermark":false,"override_rejected_reason":null}
      """)
  }

  static func chapterOpen() -> String {
    sseFrame(
      """
      {"event":"chapter_open","chapter_id":"ch_01","chapter_index":0,"title":"主楼","earcon_cue":"TOPIC_SWITCH"}
      """)
  }

  static func windowPaused(
    taskId: String, lastSeq: Int, epoch: Int, revision: Int, bufferedSec: Int,
    emitted: Int, remaining: Int
  ) -> String {
    sseFrame(
      """
      {"event":"window_paused","resume_cursor":{"ephemeral_task_id":"\(taskId)","last_ack_utterance_seq":\(lastSeq),"controller_epoch":\(epoch),"demand_revision":\(revision)},"controller_epoch":\(epoch),"demand_revision":\(revision),"buffered_audio_sec":\(bufferedSec),"emitted_utterance_count":\(emitted),"remaining_utterance_count":\(remaining)}
      """)
  }

  func utterance(seq: Int, durationMs: Int, audioSha: String) -> String {
    let unit = post.units[seq - 1]
    let srvSha = String(repeating: "e", count: 64)
    return sseFrame(
      """
      {"event":"utterance_ready","utterance_seq":\(seq),"utterance_id":"utt_\(seq)","chapter_id":"ch_01","utterance_kind":"SAME_LANG_VERBATIM","unit_id":"\(unit.unitId)","text_sha256":"\(unit.textSha256)","server_text_sha256":"\(srvSha)","audio_sha256":"\(audioSha)","translated_tts_text":null,"host_text":null,"voice_slot":"OP_DEDICATED","emotion":"NEUTRAL","pause_before_ms":0,"audio_descriptor":{"stream_url":"\(Self.url(seq))","audio_duration_ms":\(durationMs),"audio_bytes":1152000,"audio_sha256":"\(audioSha)","audio_codec_profile":"pcm_f32le_48k_mono"}}
      """)
  }

  func makeEncodedClip(durationSec: Int, amplitude: Float) -> (data: Data, sha256: String) {
    let frames = 48_000 * durationSec
    let data = PcmAudioCodec.encodePcmFloat32(
      PcmAudioBuffer(
        samples: Array(repeating: amplitude, count: frames), sampleRateHz: 48_000, channelCount: 1)
    )
    let sha = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    return (data, sha)
  }

  func scheduledUtteranceIds() async -> [String] {
    await backend.scheduledSpeechBuffers().map(\.utteranceId)
  }

  func waitUntilScheduledCount(atLeast target: Int) async -> Bool {
    for _ in 0..<200 {
      if await backend.scheduledSpeechBuffers().count >= target { return true }
      try? await Task.sleep(nanoseconds: 5_000_000)
    }
    return await backend.scheduledSpeechBuffers().count >= target
  }

  static func make(directory: URL, config: AudioRuntimeConfig) async throws -> SlidingWindowFixture
  {
    let keychain = InMemoryKeychainVault()
    let postStore = try EncryptedPostStore(rootDirectory: directory, keychain: keychain)
    let units = (1...4).map { idx in
      CanonicalUnit(
        unitId: "u_\(idx)", unitKind: idx == 1 ? .postBody : .comment, authorId: "a_\(idx)",
        isAnonymous: false, parentId: nil, rawText: "第\(idx)段完整测试内容。")
    }
    let post = CanonicalPost(
      postId: "post_sw",
      sourceUrl: "https://example.com/sw",
      sourceDomain: "example.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: units
    )
    try await postStore.savePost(post, nowEpochMs: 1_763_600_000_000)

    let backend = InMemoryAudioRenderBackend()
    let streamTransport = ScriptedSlidingWindowTransport()
    let audioTransport = MutableAudioPayloadTransport()
    let clock = ControllableAudioClock(initialEpochMs: 1_763_600_000_000)
    let engine = buildEngine(
      postStore: postStore,
      keychain: keychain,
      cacheDirectory: directory.appendingPathComponent("cache"),
      streamTransport: streamTransport,
      audioTransport: audioTransport,
      backend: backend,
      clock: clock,
      config: config,
      localSynthesizer: MockLocalSpeechSynthesizer(),
      localTranslator: MockLocalTextTranslator(supportedPairs: [])
    )
    return SlidingWindowFixture(
      post: post,
      engine: engine,
      backend: backend,
      streamTransport: streamTransport,
      audioTransport: audioTransport,
      clock: clock
    )
  }

  static func buildEngine(
    postStore: any EncryptedPostStoring,
    keychain: any KeychainStoring,
    cacheDirectory: URL,
    streamTransport: any StreamingHttpTransport,
    audioTransport: any AudioDataTransport,
    backend: any AudioRenderBackend,
    clock: any AudioClock,
    config: AudioRuntimeConfig,
    localSynthesizer: any LocalSpeechSynthesizing,
    localTranslator: any LocalTextTranslating
  ) -> PlaybackEngine {
    let router = RegionalEndpointRouter(homeRegion: .globalRegion)
    let signer = RequestHmacSigner(
      signingKey: SymmetricKey(data: Data("test-hmac-secret-32-bytes-key-01".utf8)),
      deviceAttestProvider: StaticDeviceAttestProvider(token: "attest_device_ok_v1")
    )
    let sseClient = SseStreamingOrchestrationClient(
      router: router,
      signer: signer,
      transport: streamTransport,
      postStore: postStore,
      clock: clock,
      config: config
    )
    let cacheStore = try? EncryptedAudioCacheStore(
      cacheDirectory: cacheDirectory, keychain: keychain, postStore: postStore)
    let integrityGate = IntegrityAssertionGate(postStore: postStore, audioCache: cacheStore)
    let mixer = AudioMixerPipeline(
      renderBackend: backend, audioTransport: audioTransport, clock: clock, config: config)
    let privacyGuard = LockScreenPrivacyGuard(publisher: SpyNowPlayingPublisher())
    let localReading = LocalReadingCoordinator(
      postStore: postStore,
      integrityGate: integrityGate,
      speechSynthesizer: localSynthesizer,
      textTranslator: localTranslator,
      config: config
    )
    return PlaybackEngine(
      postStore: postStore,
      sseClient: sseClient,
      integrityGate: integrityGate,
      audioCache: cacheStore,
      mixer: mixer,
      localReading: localReading,
      privacyGuard: privacyGuard,
      networkMonitor: FixedNetworkStatusMonitor(connected: true),
      clock: clock,
      config: config
    )
  }
}
