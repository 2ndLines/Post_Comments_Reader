import CryptoKit
import Foundation
import SharedKit

@testable import PostCommentsReader

struct RecordedHttpRequest: Sendable {
  let url: URL
  let method: String
  let headers: [String: String]
  let body: Data?
}

final actor MockOnboardingTransport: StreamingHttpTransport {
  private let listJson: String
  private let manifestsByUrl: [String: Data]
  private(set) var recordedRequests: [RecordedHttpRequest] = []

  init(listJson: String, manifestsByUrl: [String: Data]) {
    self.listJson = listJson
    self.manifestsByUrl = manifestsByUrl
  }

  func fetchData(url: URL, method: String, headers: [String: String], body: Data?) async throws
    -> (statusCode: Int, data: Data)
  {
    recordedRequests.append(
      RecordedHttpRequest(url: url, method: method, headers: headers, body: body))
    if url.path.hasSuffix("/v2/onboarding/samples") {
      return (200, Data(listJson.utf8))
    }
    if let data = manifestsByUrl[url.absoluteString] {
      return (200, data)
    }
    return (404, Data())
  }

  func openSseStream(url: URL, headers: [String: String], body: Data) async
    -> AsyncThrowingStream<Data, Error>
  {
    AsyncThrowingStream { continuation in
      continuation.finish()
    }
  }
}

enum MockStreamAttempt: Sendable {
  case stream(chunks: [Data], dropAfterLastChunk: Bool, initialDelayMs: Int)
  case httpError(statusCode: Int, jsonBody: String)
  case transportFailure(AudioEngineError)
}

final actor MockStreamingTransport: StreamingHttpTransport {
  private var attempts: [MockStreamAttempt]
  private(set) var capturedBodies: [Data] = []
  private(set) var capturedHeaders: [[String: String]] = []

  init(attempts: [MockStreamAttempt]) {
    self.attempts = attempts
  }

  func fetchData(url: URL, method: String, headers: [String: String], body: Data?) async throws
    -> (statusCode: Int, data: Data)
  {
    (404, Data())
  }

  func openSseStream(url: URL, headers: [String: String], body: Data) async
    -> AsyncThrowingStream<Data, Error>
  {
    capturedBodies.append(body)
    capturedHeaders.append(headers)
    let next: MockStreamAttempt =
      attempts.isEmpty ? .transportFailure(.networkDisconnected) : attempts.removeFirst()
    return AsyncThrowingStream { continuation in
      Task {
        switch next {
        case .stream(let chunks, let dropAfterLastChunk, let initialDelayMs):
          if initialDelayMs > 0 {
            try? await Task.sleep(nanoseconds: UInt64(initialDelayMs) * 1_000_000)
          }
          for chunk in chunks {
            continuation.yield(chunk)
          }
          if dropAfterLastChunk {
            continuation.finish(throwing: AudioEngineError.streamInterrupted)
          } else {
            continuation.finish()
          }
        case .httpError(let statusCode, let jsonBody):
          let mapped: AudioEngineError =
            switch statusCode {
            case 402: .quotaExhaustedUpgradeRequired
            case 403: .tierUpgradeRequired
            case 429: .dailyFupExceeded
            default:
              .httpError(
                statusCode: statusCode,
                errorCode: "HTTP_\(statusCode)",
                message: jsonBody,
                traceId: headers["X-Trace-ID"] ?? ""
              )
            }
          continuation.finish(throwing: mapped)
        case .transportFailure(let err):
          continuation.finish(throwing: err)
        }
      }
    }
  }
}

enum MockAudioFetchResult: Sendable {
  case success(Data)
  case delayedSuccess(data: Data, delayMs: Int)
  case failure(delayMs: Int)
}

final actor MockAudioPayloadTransport: AudioDataTransport {
  private let payloadsByUrl: [String: MockAudioFetchResult]
  private(set) var requestCountByUrl: [String: Int] = [:]

  init(payloadsByUrl: [String: MockAudioFetchResult]) {
    self.payloadsByUrl = payloadsByUrl
  }

  func downloadAudio(url: URL) async throws -> Data {
    let key = url.absoluteString
    requestCountByUrl[key, default: 0] += 1
    guard let entry = payloadsByUrl[key] else {
      throw AudioEngineError.audioDownloadFailed(reason: "Not mocked: \(key)")
    }
    switch entry {
    case .success(let data):
      return data
    case .delayedSuccess(let data, let delayMs):
      if delayMs > 0 {
        try await Task.sleep(nanoseconds: UInt64(delayMs) * 1_000_000)
      }
      return data
    case .failure(let delayMs):
      if delayMs > 0 {
        try await Task.sleep(nanoseconds: UInt64(delayMs) * 1_000_000)
      }
      throw AudioEngineError.audioDownloadFailed(reason: "Injected timeout")
    }
  }
}

final actor SimulatedAudioClock: AudioClock {
  private var currentEpochMs: Int64

  init(initialEpochMs: Int64) {
    self.currentEpochMs = initialEpochMs
  }

  func nowEpochMs() async -> Int64 {
    currentEpochMs
  }

  func advanceByMs(_ deltaMs: Int64) {
    currentEpochMs += deltaMs
  }

  func sleepMs(_ durationMs: Int) async throws {
    if durationMs > 0 {
      try await Task.sleep(nanoseconds: UInt64(durationMs) * 1_000_000)
      currentEpochMs += Int64(durationMs)
    }
  }
}

struct FixedNetworkStatusMonitor: NetworkStatusMonitoring {
  let connected: Bool
  func isConnected() async -> Bool { connected }
}

struct StaticDeviceAttestProvider: DeviceAttestProviding {
  let token: String
  func currentAttestationToken() async -> String { token }
}

struct FixedNonceGenerator: NonceGenerating {
  let nonce: String
  func nextNonce() -> String { nonce }
}

struct FixedTraceIdGenerator: TraceIdGenerating {
  let traceId: String
  func nextTraceId() -> String { traceId }
}

struct SpokenRecord: Sendable, Equatable {
  let text: String
  let languageCode: String
}

final actor MockOfflineSpeechSynthesizer: OfflineSpeechSynthesizing {
  private(set) var recordedUtterances: [SpokenRecord] = []

  func speak(text: String, languageCode: String, rate: Double) async throws {
    recordedUtterances.append(SpokenRecord(text: text, languageCode: languageCode))
  }

  func stopSpeaking() async {}
}

/// Speech that blocks until the test finishes each utterance, so pause / resume / cancel can be
/// exercised while a local reading is genuinely in progress.
final actor GatedOfflineSpeechSynthesizer: OfflineSpeechSynthesizing {
  private(set) var startedTexts: [String] = []
  private(set) var pauseCount = 0
  private(set) var continueCount = 0
  private var pending: CheckedContinuation<Void, Never>?

  func speak(text: String, languageCode: String, rate: Double) async throws {
    startedTexts.append(text)
    await withCheckedContinuation { pending = $0 }
  }

  func stopSpeaking() async { finishCurrentUtterance() }
  func pauseSpeaking() async { pauseCount += 1 }
  func continueSpeaking() async { continueCount += 1 }

  func finishCurrentUtterance() {
    pending?.resume()
    pending = nil
  }

  func waitUntilStarted(count: Int) async {
    for _ in 0..<200 where startedTexts.count < count {
      try? await Task.sleep(nanoseconds: 5_000_000)
    }
  }
}

final actor MockOfflineTextTranslator: OfflineTextTranslating {
  private let supportedPairs: Set<String>
  private(set) var translatedInputs: [String] = []

  init(supportedPairs: Set<String>) {
    self.supportedPairs = supportedPairs
  }

  func isLanguagePackAvailable(from sourceLang: String, to targetLang: String) async -> Bool {
    supportedPairs.contains("\(sourceLang)->\(targetLang)")
  }

  func translate(text: String, from sourceLang: String, to targetLang: String) async throws
    -> String
  {
    translatedInputs.append(text)
    guard supportedPairs.contains("\(sourceLang)->\(targetLang)") else {
      throw AudioEngineError.offlineTranslationPackUnavailable(
        sourceLang: sourceLang, targetLang: targetLang)
    }
    return "[离线译文:\(targetLang)] \(text)"
  }
}

final actor SpyNowPlayingPublisher: NowPlayingInfoPublishing {
  private(set) var latestMetadata: NowPlayingMetadata?

  func publish(_ metadata: NowPlayingMetadata) async {
    latestMetadata = metadata
  }
}

func makeTestEngine(
  postStore: any EncryptedPostStoring,
  keychain: any KeychainStoring,
  cacheDirectory: URL,
  streamTransport: any StreamingHttpTransport,
  audioTransport: any AudioDataTransport,
  renderBackend: any AudioRenderBackend = InMemoryAudioRenderBackend(),
  networkMonitor: any NetworkStatusMonitoring = FixedNetworkStatusMonitor(connected: true),
  offlineSynthesizer: any OfflineSpeechSynthesizing = MockOfflineSpeechSynthesizer(),
  offlineTranslator: any OfflineTextTranslating = MockOfflineTextTranslator(supportedPairs: []),
  nowPlayingPublisher: any NowPlayingInfoPublishing = SpyNowPlayingPublisher(),
  homeRegion: RegionCode = .globalRegion
) -> PlaybackEngine {
  let router = RegionalEndpointRouter(homeRegion: homeRegion)
  let signer = RequestHmacSigner(
    signingKey: SymmetricKey(data: Data("test-hmac-secret-32-bytes-key-01".utf8)),
    deviceAttestProvider: StaticDeviceAttestProvider(token: "attest_device_ok_v1")
  )
  let clock = SimulatedAudioClock(initialEpochMs: 1_763_600_000_000)
  let sseClient = SseStreamingOrchestrationClient(
    router: router,
    signer: signer,
    transport: streamTransport,
    postStore: postStore,
    clock: clock
  )
  let cacheStore = try? EncryptedAudioCacheStore(
    cacheDirectory: cacheDirectory,
    keychain: keychain,
    postStore: postStore
  )
  let integrityGate = IntegrityAssertionGate(postStore: postStore, audioCache: cacheStore)
  let mixer = AudioMixerPipeline(
    renderBackend: renderBackend,
    audioTransport: audioTransport,
    clock: clock
  )
  let bookmarkStore = try? FileEncryptedBookmarkStore(
    directory: cacheDirectory.deletingLastPathComponent().appendingPathComponent("bookmarks"),
    keychain: keychain
  )
  let privacyGuard = LockScreenPrivacyGuard(publisher: nowPlayingPublisher)
  let offlineCoordinator = OfflineFallbackCoordinator(
    postStore: postStore,
    integrityGate: integrityGate,
    speechSynthesizer: offlineSynthesizer,
    textTranslator: offlineTranslator,
    mixer: mixer
  )
  return PlaybackEngine(
    postStore: postStore,
    sseClient: sseClient,
    integrityGate: integrityGate,
    audioCache: cacheStore,
    mixer: mixer,
    offlineCoordinator: offlineCoordinator,
    privacyGuard: privacyGuard,
    bookmarkStore: bookmarkStore,
    networkMonitor: networkMonitor,
    clock: clock
  )
}
