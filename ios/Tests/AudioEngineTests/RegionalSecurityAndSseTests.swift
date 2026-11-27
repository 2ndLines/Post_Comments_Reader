import CryptoKit
import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

struct RegionalSecurityAndSseTests {
  @Test func `Regional router binds immutably to home region and rejects mismatch`() throws {
    let cnRouter = RegionalEndpointRouter(homeRegion: .cnRegion)
    #expect(
      try cnRouter.orchestrateURL(tokenRegion: .cnRegion).absoluteString
        == "https://cn-edge.reader.internal\(ConvergedApiRoute.streamsOrchestrate.rawValue)"
    )
    #expect(
      cnRouter.onboardingSamplesURL().absoluteString
        == "https://cn-edge.reader.internal\(ConvergedApiRoute.onboardingSamples.rawValue)"
    )
    #expect(
      throws: AudioEngineError.regionBindingMismatch(expected: .cnRegion, actual: .globalRegion)
    ) {
      try cnRouter.orchestrateURL(tokenRegion: .globalRegion)
    }

    let globalRouter = RegionalEndpointRouter(homeRegion: .globalRegion)
    #expect(
      try globalRouter.orchestrateURL(tokenRegion: .globalRegion).absoluteString
        == "https://global-edge.reader.internal\(ConvergedApiRoute.streamsOrchestrate.rawValue)"
    )
  }

  @Test func `SPKI pinning supports primary and backup rotation and blocks untrusted chain`() {
    let pinStore = RegionalSpkiPinStore(
      pinsByRegion: [
        .cnRegion: SpkiPinSet(
          primarySha256: "primary-cn-spki-hash-001",
          backupSha256: "backup-cn-spki-hash-002"
        ),
        .globalRegion: SpkiPinSet(
          primarySha256: "primary-global-spki-hash-001",
          backupSha256: "backup-global-spki-hash-002"
        ),
      ]
    )
    let evaluator = SpkiPinningEvaluator(pinStore: pinStore)

    #expect(
      evaluator.evaluateChain(
        spkiSha256Hashes: ["leaf-other", "primary-cn-spki-hash-001"],
        region: .cnRegion
      ) == .trusted(matchedPinType: .primary)
    )
    #expect(
      evaluator.evaluateChain(
        spkiSha256Hashes: ["backup-cn-spki-hash-002"],
        region: .cnRegion
      ) == .trusted(matchedPinType: .backup)
    )
    #expect(
      evaluator.evaluateChain(
        spkiSha256Hashes: ["primary-global-spki-hash-001"],
        region: .cnRegion
      ) == .rejected(reason: "SPKI_PIN_MISMATCH")
    )
  }

  @Test func `Request HMAC signer produces required headers and detects tampering`() async throws {
    let secret = SymmetricKey(data: Data("pcr_cn_payload_hmac_secret_v26".utf8))
    let signer = RequestHmacSigner(
      signingKey: secret,
      accessTokenProvider: StaticAccessTokenProvider(token: "tok_test_cn_v26"),
      deviceAttestProvider: StaticDeviceAttestProvider(token: "attest_device_ok_v1"),
      nonceGenerator: FixedNonceGenerator(nonce: "0123456789abcdef0123456789abcdef"),
      traceIdGenerator: FixedTraceIdGenerator(traceId: "trace_test_0001")
    )
    let body = Data("{\"post_id\":\"p1\"}".utf8)
    let headers = await signer.signRequestAsync(
      method: "POST",
      path: ConvergedApiRoute.streamsOrchestrate.rawValue,
      region: .cnRegion,
      nowEpochMs: 1_763_600_123_456,
      body: body
    )

    #expect(headers["Authorization"] == "Bearer tok_test_cn_v26")
    #expect(headers["X-Trace-ID"] == "trace_test_0001")
    #expect(headers["X-Region-Code"] == "CN-Region")
    #expect(headers["X-Timestamp"] == "1763600123")
    #expect(headers["X-Nonce"] == "0123456789abcdef0123456789abcdef")
    #expect(headers["X-Device-Attest"] == "attest_device_ok_v1")
    // Exact cross-end test vector matching BFF raw UTF-8 body canonical string for v3 orchestrate
    #expect(
      headers["X-Payload-HMAC"]
        == "676450ac89f7067ab8e59221c11720621e95fd95c2a5fba060624864da3a41d8"
    )
    #expect(
      signer.verifyHeaders(
        headers,
        method: "POST",
        path: ConvergedApiRoute.streamsOrchestrate.rawValue,
        region: .cnRegion,
        body: body
      )
    )
    #expect(
      !signer.verifyHeaders(
        headers,
        method: "POST",
        path: ConvergedApiRoute.streamsOrchestrate.rawValue,
        region: .cnRegion,
        body: Data("{\"post_id\":\"tampered\"}".utf8)
      )
    )
  }

  @Test
  func `Onboarding samples require Bearer and home region auth and reject tampered manifest`()
    async throws
  {
    let unit = CanonicalUnit(
      unitId: "u_sample_post",
      unitKind: .postBody,
      authorId: "op_sample",
      isAnonymous: false,
      parentId: nil,
      rawText: "登录后预置样帖正文内容"
    )
    let samplePost = CanonicalPost(
      postId: "sample_01",
      sourceUrl: "https://example.internal/sample_01",
      sourceDomain: "example.internal",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [unit]
    )
    let validManifest = OnboardingSampleManifest(
      post: samplePost,
      pregeneratedAudioByUnitId: [
        "u_sample_post": AudioDescriptor(
          streamUrl: "https://global-edge.reader.internal/pub/sample_01.pcm",
          durationMs: 2400,
          audioSha256: String(repeating: "a", count: 64)
        )
      ]
    )
    let tamperedUnit = CanonicalUnitWire(
      unitId: "u_sample_post",
      unitKind: .postBody,
      authorId: "op_sample",
      isAnonymous: false,
      parentId: nil,
      lineageDegraded: false,
      mediaOnlyType: .none,
      upvotes: 10,
      publishedOffsetHours: 0,
      cleanText: "被篡改后的文本",
      textSha256: unit.textSha256
    )

    let transport = MockOnboardingTransport(
      listJson: """
        {"samples":[{"post_id":"sample_01","title":"样帖一","manifest_url":"https://global-edge.reader.internal/static/sample_01.json"}]}
        """,
      manifestsByUrl: [
        "https://global-edge.reader.internal/static/sample_01.json": try JSONEncoder().encode(
          validManifest),
        "https://global-edge.reader.internal/static/tampered.json": try JSONEncoder().encode(
          OnboardingSampleManifestWire(
            postId: "sample_bad",
            sourceDomain: "example.internal",
            detectedSourceLang: "zh-CN",
            units: [tamperedUnit]
          )),
      ]
    )

    let unauthLoader = OnboardingSampleLoader(
      router: RegionalEndpointRouter(homeRegion: .globalRegion),
      transport: transport,
      accessTokenProvider: StaticAccessTokenProvider(token: "")
    )
    await #expect(
      throws: AudioEngineError.httpError(
        statusCode: 401,
        errorCode: "INVALID_AUTH_TOKEN",
        message: "Bearer token is required for onboarding samples.",
        traceId: ""
      )
    ) {
      _ = try await unauthLoader.fetchSampleList()
    }

    let loader = OnboardingSampleLoader(
      router: RegionalEndpointRouter(homeRegion: .globalRegion),
      transport: transport,
      accessTokenProvider: StaticAccessTokenProvider(token: "tok_onboard_global_v27")
    )
    await #expect(
      throws: AudioEngineError.regionBindingMismatch(
        expected: .globalRegion,
        actual: .cnRegion
      )
    ) {
      _ = try await loader.fetchSampleList(tokenRegion: .cnRegion)
    }

    let samples = try await loader.fetchSampleList(tokenRegion: .globalRegion)
    #expect(samples.count == 1)
    #expect(samples[0].postId == "sample_01")
    let recorded = await transport.recordedRequests
    let sampleListRequest = try #require(
      recorded.first(where: { $0.url.path.hasSuffix(ConvergedApiRoute.onboardingSamples.rawValue) })
    )
    #expect(sampleListRequest.headers["Authorization"] == "Bearer tok_onboard_global_v27")
    #expect(sampleListRequest.headers["X-Region-Code"] == "Global-Region")

    let loaded = try await loader.loadAndVerifyManifest(from: samples[0].manifestUrl)
    #expect(loaded.post.postId == "sample_01")

    let badUrl = try #require(
      URL(string: "https://global-edge.reader.internal/static/tampered.json"))
    await #expect(
      throws: AudioEngineError.integrityViolation(postId: "sample_bad", unitId: "u_sample_post")
    ) {
      _ = try await loader.loadAndVerifyManifest(from: badUrl)
    }
  }

  @Test func `Replayed utterance after a drop is yielded once even before the consumer acks`()
    async throws
  {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_sse_lag_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: InMemoryKeychainVault())
    let unit = CanonicalUnit(
      unitId: "u_main", unitKind: .postBody, authorId: "op_1", isAnonymous: false,
      parentId: nil, rawText: "主帖")
    let post = CanonicalPost(
      postId: "post_sse_lag", sourceUrl: "https://www.zhihu.com/question/1",
      sourceDomain: "www.zhihu.com", clientCacheDomain: .privateDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .nativeTrack, detectedAudioLang: "zh-CN"),
      units: [unit])
    try await postStore.savePost(post, nowEpochMs: 1_000_000)

    func host(_ seq: Int) -> String {
      sseLine(
        """
        {"event":"utterance_ready","utterance_seq":\(seq),"utterance_id":"utt_\(seq)","chapter_id":"ch_01","utterance_kind":"HOST_TRANSITION","voice_slot":"HOST_PRIMARY","emotion":"NEUTRAL","pause_before_ms":100,"host_text":"第\(seq)句。","audio_descriptor":{"stream_url":"https://cn-edge.reader.internal/a\(seq).pcm","duration_ms":1000,"audio_sha256":"\(String(repeating: "a", count: 64))"}}
        """)
    }
    let meta = sseLine(
      """
      {"event":"session_meta","ephemeral_task_id":"tsk_lag","detected_source_lang":"zh-CN","effective_target_lang":"zh-CN","need_translation":false,"effective_cache_domain":"PRIVATE","compliance_flags":{"ai_generated_disclosure":true,"deep_synthesis_watermark":true},"override_rejected_reason":null}
      """)
    let transport = MockStreamingTransport(attempts: [
      .stream(
        chunks: [Data((meta + host(1) + host(2)).utf8)], dropAfterLastChunk: true,
        initialDelayMs: 0),
      .stream(
        chunks: [Data((host(2) + host(3)).utf8)], dropAfterLastChunk: false, initialDelayMs: 0),
    ])
    let client = SseStreamingOrchestrationClient(
      router: RegionalEndpointRouter(homeRegion: .cnRegion),
      signer: RequestHmacSigner(
        signingKey: SymmetricKey(size: .bits256),
        accessTokenProvider: StaticAccessTokenProvider(token: "t"),
        deviceAttestProvider: StaticDeviceAttestProvider(token: "a")),
      transport: transport, postStore: postStore,
      clock: SimulatedAudioClock(initialEpochMs: 1_763_600_000_000))

    var seqs: [Int] = []
    let stream = client.streamOrchestration(
      post: post,
      languagePrefs: LanguagePreferences(
        targetLang: .zhCn, passthroughLangs: [.zhCn], perPostOverride: .auto),
      directorPrefs: DirectorPreferences())
    // The consumer never acks: the player has not finished any utterance yet.
    for try await item in stream {
      if case .utteranceReady(let utt) = item.event { seqs.append(utt.utteranceSeq) }
    }

    #expect(seqs == [1, 2, 3])
    let bodies = await transport.capturedBodies
    let reconnect = try JSONDecoder().decode(OrchestrateRequestWireSpy.self, from: bodies[1])
    #expect(reconnect.resumeCursor?.lastAckUtteranceSeq == 0)
  }

  @Test func `SSE streaming parses all events, triggers tuning earcon, and resumes losslessly`()
    async throws
  {
    let dir = FileManager.default.temporaryDirectory.appendingPathComponent(
      "pcr_sse_\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }
    let postStore = try EncryptedPostStore(rootDirectory: dir, keychain: InMemoryKeychainVault())

    let mainUnit = CanonicalUnit(
      unitId: "u_main",
      unitKind: .postBody,
      authorId: "op_1",
      isAnonymous: false,
      parentId: nil,
      rawText: "主帖本地真实文本"
    )
    let sameLangUnit = CanonicalUnit(
      unitId: "u_cmt_1",
      unitKind: .comment,
      authorId: "u_a",
      isAnonymous: false,
      parentId: nil,
      rawText: "同语种本地未篡改评论正文"
    )
    let foreignUnit = CanonicalUnit(
      unitId: "u_cmt_2",
      unitKind: .comment,
      authorId: "u_b",
      isAnonymous: false,
      parentId: nil,
      rawText: "Original foreign comment text."
    )
    let imageUnit = CanonicalUnit(
      unitId: "u_cmt_3",
      unitKind: .comment,
      authorId: "u_c",
      isAnonymous: false,
      parentId: nil,
      mediaOnlyType: .image,
      rawText: ""
    )
    let post = CanonicalPost(
      postId: "post_sse_01",
      sourceUrl: "https://www.zhihu.com/question/999",
      sourceDomain: "www.zhihu.com",
      clientCacheDomain: .privateDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: true, videoChapterMode: .nativeTrack, detectedAudioLang: "zh-CN"),
      units: [mainUnit, sameLangUnit, foreignUnit, imageUnit]
    )
    try await postStore.savePost(post, nowEpochMs: 1_000_000)

    let firstStreamEvents = [
      sseLine(
        """
        {"event":"session_meta","ephemeral_task_id":"tsk_resume_9988","detected_source_lang":"zh-CN","effective_target_lang":"zh-CN","need_translation":false,"effective_cache_domain":"PRIVATE","compliance_flags":{"ai_generated_disclosure":true,"deep_synthesis_watermark":true},"override_rejected_reason":null}
        """),
      sseLine(
        """
        {"event":"video_chapter_directive","chapter_id":"ch_00","directive":"PLAY_NATIVE_TRACK","fallback_notice":null}
        """),
      sseLine(
        """
        {"event":"chapter_open","chapter_id":"ch_01","chapter_index":1,"title":"核心讨论","earcon_cue":"TOPIC_SWITCH"}
        """),
      sseLine(
        """
        {"event":"utterance_ready","utterance_seq":1,"utterance_id":"utt_1","chapter_id":"ch_01","utterance_kind":"HOST_TRANSITION","voice_slot":"HOST_PRIMARY","emotion":"NEUTRAL","pause_before_ms":350,"host_text":"下面来看核心观点。","audio_descriptor":{"stream_url":"https://cn-edge.reader.internal/a1.pcm","duration_ms":1200,"audio_sha256":"\(String(repeating: "1", count: 64))"}}
        """),
      sseLine(
        """
        {"event":"utterance_ready","utterance_seq":2,"utterance_id":"utt_2","chapter_id":"ch_01","utterance_kind":"SAME_LANG_VERBATIM","unit_id":"u_cmt_1","text_sha256":"\(sameLangUnit.textSha256)","voice_slot":"NETIZEN_SLOT_0","emotion":"EMPHATIC","pause_before_ms":200,"audio_descriptor":{"stream_url":"https://cn-edge.reader.internal/a2.pcm","duration_ms":2100,"audio_sha256":"\(String(repeating: "2", count: 64))"}}
        """),
    ]

    let reconnectEvents = [
      // Duplicate seq 2 should be deduplicated on lossless resume
      firstStreamEvents[4],
      sseLine(
        """
        {"event":"utterance_ready","utterance_seq":3,"utterance_id":"utt_3","chapter_id":"ch_01","utterance_kind":"CROSS_LANG_TRANSLATED","unit_id":"u_cmt_2","source_text_sha256":"\(foreignUnit.textSha256)","translated_tts_text":"跨语种翻译后文本。","voice_slot":"NETIZEN_SLOT_1","emotion":"NEUTRAL","pause_before_ms":200,"audio_descriptor":{"stream_url":"https://cn-edge.reader.internal/a3.pcm","duration_ms":1900,"audio_sha256":"\(String(repeating: "3", count: 64))"}}
        """),
      sseLine(
        """
        {"event":"utterance_ready","utterance_seq":4,"utterance_id":"utt_4","chapter_id":"ch_01","utterance_kind":"MEDIA_NOTICE","unit_id":"u_cmt_3","voice_slot":"HOST_PRIMARY","emotion":"NEUTRAL","pause_before_ms":550,"notice_text":"该条回复包含图片内容，可在原文视图查阅原帖。","audio_descriptor":{"stream_url":"https://cn-edge.reader.internal/a4.pcm","duration_ms":1500,"audio_sha256":"\(String(repeating: "4", count: 64))"}}
        """),
      sseLine(
        """
        {"event":"metering_checkpoint","billed_standard_duration_ms":6700,"remaining_quota_ms":1793300}
        """),
      sseLine(
        """
        {"event":"quota_exhausted_handover","completed_utterance_seq":4,"remaining_quota_ms":0,"handover_units":[{"unit_id":"u_main","utterance_kind":"SAME_LANG_VERBATIM","text_sha256":"\(mainUnit.textSha256)","translated_tts_text":null}]}
        """),
    ]

    // Hold the drop until the consumer has acked seq 2, so the reconnect cursor is deterministic.
    let acks = AckLatch()
    let transport = MockStreamingTransport(attempts: [
      .stream(
        chunks: chunkUtf8Split(firstStreamEvents.joined(), chunkSizeBytes: 17),
        dropAfterLastChunk: true, initialDelayMs: 600,
        beforeDrop: { await acks.wait(untilSeq: 2) }),
      .stream(
        chunks: [Data(reconnectEvents.joined().utf8)], dropAfterLastChunk: false, initialDelayMs: 10
      ),
    ])

    let clock = SimulatedAudioClock(initialEpochMs: 1_763_600_000_000)
    let signer = RequestHmacSigner(
      signingKey: SymmetricKey(size: .bits256),
      accessTokenProvider: StaticAccessTokenProvider(token: "sse_bearer_token_v26"),
      deviceAttestProvider: StaticDeviceAttestProvider(token: "attest_ok_12345")
    )
    let client = SseStreamingOrchestrationClient(
      router: RegionalEndpointRouter(homeRegion: .cnRegion),
      signer: signer,
      transport: transport,
      postStore: postStore,
      clock: clock,
      config: AudioRuntimeConfig(tuningWaitEarconThresholdMs: 500)
    )

    let tuningTriggered = LockedFlag()
    var receivedEvents: [SseStreamEvent] = []
    let stream = client.streamOrchestration(
      post: post,
      languagePrefs: LanguagePreferences(
        targetLang: .zhCn,
        passthroughLangs: [.zhCn],
        perPostOverride: .auto
      ),
      directorPrefs: DirectorPreferences(),
      onTuningWaitEarconRequired: {
        await tuningTriggered.setTrue()
      }
    )

    for try await item in stream {
      receivedEvents.append(item.event)
      if case .utteranceReady(let utt) = item.event {
        await client.acknowledgeUtterance(seq: utt.utteranceSeq)
        await acks.ack(utt.utteranceSeq)
      }
    }

    let earconFired = await tuningTriggered.value
    #expect(earconFired)
    let bodies = await transport.capturedBodies
    let capturedHeaders = await transport.capturedHeaders
    #expect(bodies.count == 2)
    #expect(capturedHeaders.count == 2)
    for (idx, hdrs) in capturedHeaders.enumerated() {
      #expect(hdrs["Authorization"] == "Bearer sse_bearer_token_v26")
      #expect(
        signer.verifyHeaders(
          hdrs,
          method: "POST",
          path: ConvergedApiRoute.streamsOrchestrate.rawValue,
          region: .cnRegion,
          body: bodies[idx]
        )
      )
    }

    // Verify reconnect carried resume_cursor with last_ack_utterance_seq == 2
    let reconnectBody = try JSONDecoder().decode(
      OrchestrateRequestWireSpy.self,
      from: bodies[1]
    )
    #expect(reconnectBody.resumeCursor?.ephemeralTaskId == "tsk_resume_9988")
    #expect(reconnectBody.resumeCursor?.lastAckUtteranceSeq == 2)

    // Verify deduplication: utterances 1, 2, 3, 4 exactly once each
    let uttSeqs = receivedEvents.compactMap { event -> Int? in
      if case .utteranceReady(let utt) = event { return utt.utteranceSeq }
      return nil
    }
    #expect(uttSeqs == [1, 2, 3, 4])

    // Verify dual-track transcript binding: same-lang reads local cleanText only
    let cards = await client.transcriptCards()
    let sameLangCard = try #require(cards.first(where: { $0.unitId == "u_cmt_1" }))
    #expect(sameLangCard.originalText == "同语种本地未篡改评论正文")
    #expect(sameLangCard.translatedText == nil)

    let crossLangCard = try #require(cards.first(where: { $0.unitId == "u_cmt_2" }))
    #expect(crossLangCard.originalText == "Original foreign comment text.")
    #expect(crossLangCard.translatedText == "跨语种翻译后文本。")
  }
}

private func sseLine(_ json: String) -> String {
  let singleLine = json.trimmingCharacters(in: .whitespacesAndNewlines)
  return "data: \(singleLine)\n\n"
}

private func chunkUtf8Split(_ text: String, chunkSizeBytes: Int) -> [Data] {
  let bytes = Array(text.utf8)
  var chunks: [Data] = []
  var idx = 0
  while idx < bytes.count {
    let end = min(idx + chunkSizeBytes, bytes.count)
    chunks.append(Data(bytes[idx..<end]))
    idx = end
  }
  return chunks
}

/// Records acknowledged sequence numbers and lets a waiter suspend until one is reached.
private actor AckLatch {
  private var highestSeq = 0
  private var waiters: [(seq: Int, continuation: CheckedContinuation<Void, Never>)] = []

  func ack(_ seq: Int) {
    highestSeq = max(highestSeq, seq)
    let ready = waiters.filter { $0.seq <= highestSeq }
    waiters.removeAll { $0.seq <= highestSeq }
    for waiter in ready { waiter.continuation.resume() }
  }

  func wait(untilSeq seq: Int) async {
    if highestSeq >= seq { return }
    await withCheckedContinuation { waiters.append((seq, $0)) }
  }
}

private actor LockedFlag {
  private(set) var value = false
  func setTrue() { value = true }
}

private struct OrchestrateRequestWireSpy: Decodable {
  let resumeCursor: ResumeCursorSpy?
  enum CodingKeys: String, CodingKey {
    case resumeCursor = "resume_cursor"
  }
}

private struct ResumeCursorSpy: Decodable {
  let ephemeralTaskId: String?
  let lastAckUtteranceSeq: Int
  enum CodingKeys: String, CodingKey {
    case ephemeralTaskId = "ephemeral_task_id"
    case lastAckUtteranceSeq = "last_ack_utterance_seq"
  }
}

private struct OnboardingSampleManifestWire: Encodable {
  let postId: String
  let sourceDomain: String
  let detectedSourceLang: String?
  let units: [CanonicalUnitWire]
  enum CodingKeys: String, CodingKey {
    case postId = "post_id"
    case sourceDomain = "source_domain"
    case detectedSourceLang = "detected_source_lang"
    case units
  }
}
