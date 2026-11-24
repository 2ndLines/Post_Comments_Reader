import CryptoKit
import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

struct AudioPayloadDecoderTests {
  @Test func `OrchestrateRequestWire encodes explicit JSON null for nullable contract fields`()
    throws
  {
    let post = CanonicalPost(
      postId: "p_null_test",
      sourceUrl: "https://news.ycombinator.com/item?id=1",
      sourceDomain: "news.ycombinator.com",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "en-US",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [
        CanonicalUnit(
          unitId: "u_1", unitKind: .postBody, authorId: "op", isAnonymous: false, parentId: nil,
          rawText: "Hello")
      ]
    )
    let wire = OrchestrateRequestWire(
      post: post,
      languagePrefs: LanguagePreferences(),
      directorPrefs: DirectorPreferences(),
      resumeCursor: nil
    )
    let encoded = try JSONEncoder().encode(wire)
    let json = String(decoding: encoded, as: UTF8.self)
    #expect(json.contains("\"parent_id\":null"))
    #expect(json.contains("\"detected_audio_lang\":null"))
  }

  @Test
  func `Prepare and start playback recover when brand new EncryptedPostStore has no root key yet`()
    async throws
  {
    let tempDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_fresh_store_\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tempDir) }
    let vault = InMemoryKeychainVault()
    let store = try EncryptedPostStore(rootDirectory: tempDir, keychain: vault)
    let post = CanonicalPost(
      postId: "p_fresh",
      sourceUrl: "https://public.samples.internal/posts/p_fresh",
      sourceDomain: "public.samples.internal",
      clientCacheDomain: .publicDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [
        CanonicalUnit(
          unitId: "u_op", unitKind: .postBody, authorId: "author_1", isAnonymous: false,
          parentId: nil, rawText: "Fresh post body text.")
      ]
    )
    let router = RegionalEndpointRouter(homeRegion: .cnRegion)
    let signer = RequestHmacSigner(signingKey: .init(size: .bits256))
    let sseClient = SseStreamingOrchestrationClient(
      router: router, signer: signer, transport: LocalLoopbackStreamingTransport(), postStore: store
    )
    let mixer = AudioMixerPipeline(
      renderBackend: InMemoryAudioRenderBackend(),
      audioTransport: LoopbackAudioDataTransport(accessTokenProvider: StaticAccessTokenProvider()))
    let gate = IntegrityAssertionGate(postStore: store)
    let offline = OfflineFallbackCoordinator(
      postStore: store, integrityGate: gate, speechSynthesizer: await AVSpeechOfflineSynthesizer(),
      mixer: mixer)
    let engine = PlaybackEngine(
      postStore: store, sseClient: sseClient, integrityGate: gate, mixer: mixer,
      offlineCoordinator: offline, privacyGuard: LockScreenPrivacyGuard(),
      remotePostLoader: { id in id == "p_fresh" ? post : nil })

    await engine.preparePlayback(postId: "p_fresh")
    let entries = await engine.transcriptEntries(forPostId: "p_fresh")
    #expect(entries.count == 1)
    #expect(entries.first?.speaker == "author_1")
  }

  @Test
  func `Audio cache scopes shared bridge utterance ids per post without false integrity halt`()
    async throws
  {
    let tempDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_cache_scope_\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tempDir) }
    let vault = InMemoryKeychainVault()
    let store = try EncryptedPostStore(rootDirectory: tempDir, keychain: vault)
    let cache = try EncryptedAudioCacheStore(
      cacheDirectory: tempDir.appendingPathComponent("audio_cache", isDirectory: true),
      keychain: vault, postStore: store)
    let bytesA = Data("audio_post_a".utf8)
    let bytesB = Data("audio_post_b".utf8)
    let shaA = SHA256.hash(data: bytesA).map { String(format: "%02x", $0) }.joined()
    let shaB = SHA256.hash(data: bytesB).map { String(format: "%02x", $0) }.joined()

    try await cache.storeVerifiedSegment(
      segmentId: "utt_2_bridge", postId: "post_a", data: bytesA, audioSha256: shaA, nowEpochMs: 10)
    // Loading same segmentId for a different post must be a clean cache miss, never an integrityViolation!
    let missB = try await cache.loadVerifiedSegment(
      segmentId: "utt_2_bridge", postId: "post_b", expectedSha256: shaB, nowEpochMs: 20)
    #expect(missB == nil)
    try await cache.storeVerifiedSegment(
      segmentId: "utt_2_bridge", postId: "post_b", data: bytesB, audioSha256: shaB, nowEpochMs: 30)
    let hitA = try await cache.loadVerifiedSegment(
      segmentId: "utt_2_bridge", postId: "post_a", expectedSha256: shaA, nowEpochMs: 40)
    let hitB = try await cache.loadVerifiedSegment(
      segmentId: "utt_2_bridge", postId: "post_b", expectedSha256: shaB, nowEpochMs: 50)
    #expect(hitA == bytesA)
    #expect(hitB == bytesB)
  }

  @Test func `Decodes RIFF PCM16 WAV payloads from BFF cleanly`() throws {
    let wav = Self.makePcm16Wav(sampleRate: 22_050, samples: [0, 16_384, -16_384, 32_767])
    let decoded = try AudioPayloadDecoder.decode(wav)
    #expect(decoded.sampleRateHz == 22_050)
    #expect(decoded.channelCount == 1)
    #expect(decoded.frameCount == 4)
    #expect(abs(decoded.samples[1] - 0.5) < 0.01)

    let resampled = AudioPayloadDecoder.resampleToMono(decoded, targetSampleRateHz: 48_000)
    #expect(resampled.sampleRateHz == 48_000)
    #expect(resampled.channelCount == 1)
    #expect(resampled.frameCount >= 8)
  }

  @Test func `Decodes PCRPCM01 payloads and rejects empty payloads`() throws {
    let raw = PcmAudioBuffer(samples: [0.1, -0.2, 0.3], sampleRateHz: 48_000, channelCount: 1)
    let encoded = PcmAudioCodec.encodePcmFloat32(raw)
    let decoded = try AudioPayloadDecoder.decode(encoded)
    #expect(decoded.frameCount == 3)
    #expect(decoded.sampleRateHz == 48_000)

    #expect(throws: AudioEngineError.invalidAudioPayload) {
      _ = try AudioPayloadDecoder.decode(Data())
    }
  }

  private static func makePcm16Wav(sampleRate: UInt32, samples: [Int16]) -> Data {
    let dataSize = UInt32(samples.count * 2)
    let riffSize = 36 + dataSize
    var data = Data()
    data.append(contentsOf: "RIFF".utf8)
    appendLE(&data, riffSize)
    data.append(contentsOf: "WAVE".utf8)
    data.append(contentsOf: "fmt ".utf8)
    appendLE(&data, UInt32(16))
    appendLE(&data, UInt16(1))
    appendLE(&data, UInt16(1))
    appendLE(&data, sampleRate)
    appendLE(&data, sampleRate * 2)
    appendLE(&data, UInt16(2))
    appendLE(&data, UInt16(16))
    data.append(contentsOf: "data".utf8)
    appendLE(&data, dataSize)
    for sample in samples {
      appendLE(&data, UInt16(bitPattern: sample))
    }
    return data
  }

  private static func appendLE(_ data: inout Data, _ value: UInt16) {
    var little = value.littleEndian
    withUnsafeBytes(of: &little) { data.append(contentsOf: $0) }
  }

  private static func appendLE(_ data: inout Data, _ value: UInt32) {
    var little = value.littleEndian
    withUnsafeBytes(of: &little) { data.append(contentsOf: $0) }
  }
}
