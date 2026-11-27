import CryptoKit
import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

private actor DynamicTestKeyProvider: HmacSigningKeyProviding {
  private var key: String
  init(key: String) { self.key = key }
  func update(_ newKey: String) { key = newKey }
  func currentSigningKeyData() async -> Data { Data(key.utf8) }
}

private actor MemoryStoreForPlayback: EncryptedPostStoring {
  private var posts: [String: CanonicalPost] = [:]
  func savePost(_ post: CanonicalPost, nowEpochMs: Int64) async throws(StorageSecurityError) {
    posts[post.postId] = post
  }
  func loadPost(postId: String) async throws(StorageSecurityError) -> CanonicalPost? {
    posts[postId]
  }
  func verifyUnitSha256(postId: String, unitId: String, expectedSha256: String)
    async throws(StorageSecurityError) -> Bool
  {
    posts[postId]?.units.first(where: { $0.unitId == unitId })?.textSha256 == expectedSha256
  }
  func recordAudioSegment(_ segment: AudioSegmentRecord) async throws(StorageSecurityError) {}
  func enforceStoragePolicy(maxAudioBytes: Int64, retentionDays: Int, nowEpochMs: Int64)
    async throws(StorageSecurityError)
  {}
  func performCryptoShredding(scope: WipeScope) async throws(StorageSecurityError) {
    posts.removeAll()
  }
}

private actor NoopSpeechSynth: LocalSpeechSynthesizing {
  private(set) var spoken: [String] = []
  func synthesize(text: String, languageCode: String) async throws -> PcmAudioBuffer {
    spoken.append(text)
    return PcmAudioBuffer(
      samples: Array(repeating: 0.05, count: 2_205), sampleRateHz: 22_050, channelCount: 1)
  }
  func cancelSynthesis() async {}
}

private actor FailingSseTransport: StreamingHttpTransport {
  func fetchData(url: URL, method: String, headers: [String: String], body: Data?)
    async throws -> (statusCode: Int, data: Data)
  {
    throw AudioEngineError.networkDisconnected
  }
  func openSseStream(url: URL, headers: [String: String], body: Data)
    -> AsyncThrowingStream<Data, Error>
  {
    AsyncThrowingStream { $0.finish(throwing: AudioEngineError.networkDisconnected) }
  }
}

private actor StubAudioTransport: AudioDataTransport {
  func downloadAudio(url: URL) async throws -> Data { Data() }
}

struct PlaybackEngineIntegrationTests {
  @Test
  func dynamicHmacSignerReflectsUpdatedSessionKey() async {
    let keyProvider = DynamicTestKeyProvider(key: "secret_v1")
    let signer = RequestHmacSigner(
      signingKeyProvider: keyProvider,
      accessTokenProvider: StaticAccessTokenProvider(token: "tok_live")
    )
    let firstHeaders = await signer.signRequestAsync(
      method: "POST", path: ConvergedApiRoute.streamsOrchestrate.rawValue, region: .cnRegion,
      nowEpochMs: 1_700_000_000_000, body: Data("{}".utf8)
    )
    #expect(firstHeaders["Authorization"] == "Bearer tok_live")
    #expect(firstHeaders["X-Payload-HMAC"]?.count == 64)

    await keyProvider.update("secret_v2")
    let secondHeaders = await signer.signRequestAsync(
      method: "POST", path: ConvergedApiRoute.streamsOrchestrate.rawValue, region: .cnRegion,
      nowEpochMs: 1_700_000_000_000, body: Data("{}".utf8)
    )
    #expect(firstHeaders["X-Payload-HMAC"] != secondHeaders["X-Payload-HMAC"])
  }

  @Test
  func playbackEngineLoadsRemotePostBuildsTranscriptAndSupportsSeekAndOfflineReading() async throws
  {
    let post = CanonicalPost(
      postId: "post_remote_1",
      sourceUrl: "https://v2ex.com/t/1",
      sourceDomain: "v2ex.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [
        CanonicalUnit(
          unitId: "u_body", unitKind: .postBody, authorId: "op_user",
          isAnonymous: false, parentId: nil, rawText: "原帖正文内容测试"),
        CanonicalUnit(
          unitId: "u_c1", unitKind: .comment, authorId: "commenter_1",
          isAnonymous: false, parentId: "u_body", rawText: "第一条真实评论"),
      ]
    )
    let store = MemoryStoreForPlayback()
    let router = RegionalEndpointRouter(homeRegion: .cnRegion)
    let signer = RequestHmacSigner(signingKey: SymmetricKey(size: .bits256))
    let sseClient = SseStreamingOrchestrationClient(
      router: router, signer: signer, transport: FailingSseTransport(), postStore: store)
    let gate = IntegrityAssertionGate(postStore: store)
    let mixer = AudioMixerPipeline(
      renderBackend: InMemoryAudioRenderBackend(), audioTransport: StubAudioTransport())
    let speech = NoopSpeechSynth()
    let localReading = LocalReadingCoordinator(
      postStore: store, integrityGate: gate, speechSynthesizer: speech)
    let engine = PlaybackEngine(
      postStore: store, sseClient: sseClient, integrityGate: gate, mixer: mixer,
      localReading: localReading, privacyGuard: LockScreenPrivacyGuard(),
      remotePostLoader: { requestedId in requestedId == post.postId ? post : nil }
    )

    try await engine.startPlayback(postId: post.postId, preferences: DirectorPreferences())
    let entries = await engine.transcriptEntries(forPostId: post.postId)
    #expect(entries.count == 2)
    #expect(entries[0].role == .postBody)
    #expect(entries[0].text == "原帖正文内容测试")
    #expect(entries[1].role == .reply)

    await engine.seek(toMilliseconds: 12_500)
    let afterSeek = await engine.currentState()
    if case .playingCloudPrimary(_, _, let elapsedMs) = afterSeek {
      #expect(elapsedMs == 12_500)
    }

    try await engine.startOfflineReading(postId: post.postId)
    // Local lines are on the same track: the route reports local playback while it plays.
    let localState = await engine.currentState()
    #expect(
      localState
        == .playingLocalOfflineFallback(postId: post.postId, reason: .midPostQuotaExhaustedHandover)
    )
    #expect(!(await speech.spoken).isEmpty)
  }
}
