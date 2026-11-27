import CryptoKit
import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

struct SseLifecycleV3Tests {
  @Test
  func `SSE client parses v3 lifecycle events and syncs task id epoch and revision`()
    async throws
  {
    let tempDir = makeTempDir("pcr_v3_sse_sync")
    defer { try? FileManager.default.removeItem(at: tempDir) }
    let (postStore, post) = try await makeSeededPostStore(rootDir: tempDir)

    let opened = makeSessionOpenedLine(taskId: "tsk_v3_open", epoch: 2, rev: 3)
    let meta = makeSessionMetaLine(taskId: "tsk_v3_open", epoch: 2, rev: 3)
    let ckpt = makeCheckpointLine(epoch: 2, rev: 4, billedMs: 1_200, quotaMs: 88_000, mc: 4_250)
    let complete = makeStreamCompleteLine(taskId: "tsk_v3_open", epoch: 2, rev: 4, count: 0)
    let transport = MockStreamingTransport(attempts: [
      .stream(
        chunks: [Data((opened + meta).utf8)],
        dropAfterLastChunk: true,
        initialDelayMs: 0
      ),
      .stream(
        chunks: [Data((ckpt + complete).utf8)],
        dropAfterLastChunk: false,
        initialDelayMs: 0
      ),
    ])

    let client = SseStreamingOrchestrationClient(
      router: RegionalEndpointRouter(homeRegion: .globalRegion),
      signer: RequestHmacSigner(
        signingKey: SymmetricKey(size: .bits256),
        accessTokenProvider: StaticAccessTokenProvider(token: "tok_v3"),
        deviceAttestProvider: StaticDeviceAttestProvider(token: "att_v3")
      ),
      transport: transport,
      postStore: postStore,
      clock: SimulatedAudioClock(initialEpochMs: 1_764_300_000_000)
    )

    var received: [SseStreamEvent] = []
    let stream = client.streamOrchestration(
      post: post,
      languagePrefs: LanguagePreferences(
        targetLang: .enUs, passthroughLangs: [], perPostOverride: .auto),
      directorPrefs: DirectorPreferences()
    )
    for try await item in stream { received.append(item.event) }

    #expect(received.count == 4)
    if case .sessionOpened(let ev) = received[0] {
      #expect(ev.ephemeralTaskId == "tsk_v3_open")
      #expect(ev.regionCode == .globalRegion)
    } else {
      Issue.record("Expected sessionOpened event")
    }
    if case .streamComplete(let done) = received[3] {
      #expect(done.emittedUtteranceCount == 0)
      #expect(done.supportCode == "SUP-V3-DONE")
    } else {
      Issue.record("Expected streamComplete event")
    }

    let bodies = await transport.capturedBodies
    #expect(bodies.count == 2)
    let reconnectSpy = try JSONDecoder().decode(OrchestrateV3BodySpy.self, from: bodies[1])
    #expect(reconnectSpy.controllerEpoch == 2)
    #expect(reconnectSpy.demandRevision == 3)
    #expect(reconnectSpy.resumeCursor?.ephemeralTaskId == "tsk_v3_open")
  }

  @Test
  func `PlaybackEngine syncs remainingMc and completes stream on stream_complete`() async throws {
    let tempDir = makeTempDir("pcr_v3_engine_mc")
    defer { try? FileManager.default.removeItem(at: tempDir) }
    let (postStore, post) = try await makeSeededPostStore(rootDir: tempDir)
    let wavBytes = makeMiniPcmWavData()
    let wavHash = sha256Hex(wavBytes)
    let audioUrl = "https://global-edge.reader.internal/v3/streams/audio/k_v3_1"

    let lines = [
      makeSessionOpenedLine(taskId: "tsk_play_1", epoch: 1, rev: 1),
      makeSessionMetaLine(taskId: "tsk_play_1", epoch: 1, rev: 1),
      sseV3Line(
        "{\"event\":\"chapter_open\",\"chapter_id\":\"ch_post\",\"chapter_index\":1,\"title\":\"Post Body\",\"earcon_cue\":\"MAIN_POST_OPEN\"}"
      ),
      makeUtteranceLine(seq: 1, url: audioUrl, sha256: wavHash),
      makeCheckpointLine(epoch: 1, rev: 1, billedMs: 1_500, quotaMs: 90_000, mc: 3_750),
      makeStreamCompleteLine(taskId: "tsk_play_1", epoch: 1, rev: 1, count: 1),
    ].joined()

    let engine = makeTestEngine(
      postStore: postStore,
      keychain: InMemoryKeychainVault(),
      cacheDirectory: tempDir.appendingPathComponent("cache"),
      streamTransport: MockStreamingTransport(attempts: [
        .stream(chunks: [Data(lines.utf8)], dropAfterLastChunk: false, initialDelayMs: 0)
      ]),
      audioTransport: MockAudioPayloadTransport(payloadsByUrl: [audioUrl: .success(wavBytes)])
    )

    try await engine.startPlayback(postId: post.postId, preferences: DirectorPreferences())
    let snapshot = await engine.metricsSnapshot()
    #expect(snapshot.remainingMc == 3_750)
    #expect(snapshot.remainingQuotaMs == 90_000)
    #expect(snapshot.billedStandardDurationMs == 1_500)
    #expect(snapshot.aiGeneratedDisclosure)
  }

  @Test
  func `stream_error parses payload and propagates quotaExhaustedUpgradeRequired`() async throws {
    let errorLine = sseV3Line(
      "{\"event\":\"stream_error\",\"error_code\":\"QUOTA_EXHAUSTED_UPGRADE_REQUIRED\",\"message\":\"Quota exhausted\",\"support_code\":\"SUP-ERR-1\",\"controller_epoch\":1,\"demand_revision\":2}"
    )
    var parser = SseFrameParser()
    let parsed = try parser.feed(Data(errorLine.utf8))
    #expect(parsed.count == 1)
    if case .streamError(let err) = parsed.first {
      #expect(err.errorCode == "QUOTA_EXHAUSTED_UPGRADE_REQUIRED")
      #expect(err.demandRevision == 2)
    } else {
      Issue.record("Expected streamError event")
    }

    let tempDir = makeTempDir("pcr_v3_stream_err")
    defer { try? FileManager.default.removeItem(at: tempDir) }
    let (postStore, post) = try await makeSeededPostStore(rootDir: tempDir)
    let streamBytes = Data(
      (makeSessionOpenedLine(taskId: "tsk_err_1", epoch: 1, rev: 1) + errorLine).utf8)
    let engine = makeTestEngine(
      postStore: postStore,
      keychain: InMemoryKeychainVault(),
      cacheDirectory: tempDir.appendingPathComponent("cache"),
      streamTransport: MockStreamingTransport(attempts: [
        .stream(chunks: [streamBytes], dropAfterLastChunk: false, initialDelayMs: 0)
      ]),
      audioTransport: MockAudioPayloadTransport(payloadsByUrl: [:])
    )

    await #expect(throws: AudioEngineError.quotaExhaustedUpgradeRequired) {
      try await engine.startPlayback(postId: post.postId, preferences: DirectorPreferences())
    }
  }
}

private func makeTempDir(_ prefix: String) -> URL {
  FileManager.default.temporaryDirectory.appendingPathComponent("\(prefix)_\(UUID().uuidString)")
}

private func makeSeededPostStore(rootDir: URL) async throws
  -> (EncryptedPostStore, CanonicalPost)
{
  let store = try EncryptedPostStore(rootDirectory: rootDir, keychain: InMemoryKeychainVault())
  let unit = CanonicalUnit(
    unitId: "u_main", unitKind: .postBody, authorId: "op_1",
    isAnonymous: false, parentId: nil, rawText: "Sample body text for SSE v3 lifecycle.")
  let post = CanonicalPost(
    postId: "post_v3_sse", sourceUrl: "https://samples.global.pcr.local/1",
    sourceDomain: "samples.global.pcr.local", clientCacheDomain: .publicDomain,
    detectedSourceLang: "en-US",
    videoChapter: VideoChapterDescriptor(
      hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
    units: [unit])
  try await store.savePost(post, nowEpochMs: 1_000_000)
  return (store, post)
}

private func sseV3Line(_ json: String) -> String { "data: \(json)\n\n" }

private func makeSessionOpenedLine(taskId: String, epoch: Int, rev: Int) -> String {
  sseV3Line(
    "{\"event\":\"session_opened\",\"ephemeral_task_id\":\"\(taskId)\",\"controller_epoch\":\(epoch),\"demand_revision\":\(rev),\"support_code\":\"SUP-V3-OPEN\",\"region_code\":\"Global-Region\",\"detected_source_lang\":\"en-US\",\"effective_target_lang\":\"en-US\",\"need_translation\":false,\"effective_cache_domain\":\"PUBLIC\"}"
  )
}

private func makeSessionMetaLine(taskId: String, epoch: Int, rev: Int) -> String {
  sseV3Line(
    "{\"event\":\"session_meta\",\"ephemeral_task_id\":\"\(taskId)\",\"controller_epoch\":\(epoch),\"demand_revision\":\(rev),\"detected_source_lang\":\"en-US\",\"effective_target_lang\":\"en-US\",\"need_translation\":false,\"effective_cache_domain\":\"PUBLIC\",\"compliance_flags\":{\"ai_generated_disclosure\":true,\"deep_synthesis_watermark\":true},\"override_rejected_reason\":null}"
  )
}

private func makeCheckpointLine(epoch: Int, rev: Int, billedMs: Int, quotaMs: Int, mc: Int)
  -> String
{
  sseV3Line(
    "{\"event\":\"metering_checkpoint\",\"controller_epoch\":\(epoch),\"demand_revision\":\(rev),\"billed_standard_duration_ms\":\(billedMs),\"remaining_quota_ms\":\(quotaMs),\"remaining_mc\":\(mc),\"metering_stage\":\"PRECHECK\"}"
  )
}

private func makeStreamCompleteLine(taskId: String, epoch: Int, rev: Int, count: Int) -> String {
  sseV3Line(
    "{\"event\":\"stream_complete\",\"ephemeral_task_id\":\"\(taskId)\",\"controller_epoch\":\(epoch),\"demand_revision\":\(rev),\"resume_cursor\":{\"ephemeral_task_id\":\"\(taskId)\",\"last_ack_utterance_seq\":0},\"support_code\":\"SUP-V3-DONE\",\"emitted_utterance_count\":\(count)}"
  )
}

private func makeUtteranceLine(seq: Int, url: String, sha256: String) -> String {
  sseV3Line(
    "{\"event\":\"utterance_ready\",\"utterance_seq\":\(seq),\"utterance_id\":\"utt_\(seq)\",\"chapter_id\":\"ch_post\",\"utterance_kind\":\"HOST_TRANSITION\",\"voice_slot\":\"HOST_PRIMARY\",\"emotion\":\"NEUTRAL\",\"pause_before_ms\":50,\"host_text\":\"Intro sentence.\",\"audio_descriptor\":{\"stream_url\":\"\(url)\",\"duration_ms\":100,\"audio_sha256\":\"\(sha256)\"}}"
  )
}

private func makeMiniPcmWavData() -> Data {
  let sampleCount = 480
  let dataBytes = UInt32(sampleCount * 2)
  var data = Data()
  data.append(contentsOf: "RIFF".utf8)
  appendLE32(&data, 36 + dataBytes)
  data.append(contentsOf: "WAVEfmt ".utf8)
  appendLE32(&data, 16)
  appendLE16(&data, 1)
  appendLE16(&data, 1)
  appendLE32(&data, 24_000)
  appendLE32(&data, 48_000)
  appendLE16(&data, 2)
  appendLE16(&data, 16)
  data.append(contentsOf: "data".utf8)
  appendLE32(&data, dataBytes)
  data.append(Data(count: Int(dataBytes)))
  return data
}

private func appendLE32(_ data: inout Data, _ val: UInt32) {
  var le = val.littleEndian
  withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
}

private func appendLE16(_ data: inout Data, _ val: UInt16) {
  var le = val.littleEndian
  withUnsafeBytes(of: &le) { data.append(contentsOf: $0) }
}

private func sha256Hex(_ data: Data) -> String {
  SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
}

private struct OrchestrateV3BodySpy: Decodable {
  let controllerEpoch: Int
  let demandRevision: Int
  let resumeCursor: ResumeCursorWire?
  enum CodingKeys: String, CodingKey {
    case controllerEpoch = "controller_epoch"
    case demandRevision = "demand_revision"
    case resumeCursor = "resume_cursor"
  }
}
