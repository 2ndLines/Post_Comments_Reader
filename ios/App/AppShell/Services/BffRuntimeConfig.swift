import ConvergedAPI
import Foundation
import SharedKit

/// Runtime BFF connection settings resolved from process environment or regional defaults.
struct BffRuntimeConfig: Sendable, Equatable {
  let defaultRegion: RegionCode
  let baseURL: URL
  let allowsLocalPlaintextHTTP: Bool

  static func fromProcessEnvironment(
    _ env: [String: String] = ProcessInfo.processInfo.environment
  ) -> BffRuntimeConfig {
    let region: RegionCode =
      if let raw = env["PCR_HOME_REGION"], let parsed = RegionCode(rawValue: raw) {
        parsed
      } else {
        RegionBundleProfile.resolveHomeRegion()
      }
    if let rawURL = env["PCR_BFF_BASE_URL"], let customURL = URL(string: rawURL) {
      let isLocalHTTP =
        customURL.scheme?.lowercased() == "http" && Self.isLoopbackHost(customURL.host)
      return BffRuntimeConfig(
        defaultRegion: region,
        baseURL: customURL,
        allowsLocalPlaintextHTTP: isLocalHTTP
      )
    }
    #if DEBUG
      if let localURL = URL(string: "http://127.0.0.1:8787") {
        return BffRuntimeConfig(
          defaultRegion: region,
          baseURL: localURL,
          allowsLocalPlaintextHTTP: true
        )
      }
    #endif
    let router = RegionalEndpointRouter(homeRegion: region)
    return BffRuntimeConfig(
      defaultRegion: region,
      baseURL: router.baseURL(),
      allowsLocalPlaintextHTTP: false
    )
  }

  func makeRouter(for region: RegionCode) -> RegionalEndpointRouter {
    if allowsLocalPlaintextHTTP {
      return RegionalEndpointRouter(
        homeRegion: region,
        cnBaseUrl: baseURL,
        globalBaseUrl: baseURL
      )
    }
    return RegionalEndpointRouter(homeRegion: region)
  }

  func makeStreamingTransport(for region: RegionCode) -> any StreamingHttpTransport {
    if allowsLocalPlaintextHTTP {
      return LocalLoopbackStreamingTransport()
    }
    return URLSessionStreamingTransport(evaluator: SpkiPinningEvaluator(), region: region)
  }

  func makeAudioDataTransport(
    for region: RegionCode,
    accessTokenProvider: any AccessTokenProviding
  ) -> any AudioDataTransport {
    let base: any AudioDataTransport =
      if allowsLocalPlaintextHTTP {
        LoopbackAudioDataTransport(accessTokenProvider: accessTokenProvider)
      } else {
        AuthenticatedPinnedAudioTransport(
          evaluator: SpkiPinningEvaluator(),
          region: region,
          accessTokenProvider: accessTokenProvider
        )
      }
    return base
  }

  private static func isLoopbackHost(_ host: String?) -> Bool {
    guard let host = host?.lowercased() else { return false }
    return host == "127.0.0.1" || host == "localhost" || host == "::1"
  }
}

/// Loopback-only HTTP/SSE transport used exclusively for local developer BFF runs (`127.0.0.1`).
actor LocalLoopbackStreamingTransport: StreamingHttpTransport {
  private let session: URLSession

  nonisolated func generatedClientTransport(streamingBodies: Bool) -> any ConvergedClientTransport {
    ConvergedAPIClientFactory.transport(session: session, streamingBodies: streamingBodies)
  }

  init() {
    let config = URLSessionConfiguration.ephemeral
    config.waitsForConnectivity = false
    config.timeoutIntervalForRequest = 120
    config.timeoutIntervalForResource = 600
    self.session = URLSession(configuration: config)
  }

  func fetchData(url: URL, method: String, headers: [String: String], body: Data?)
    async throws -> (statusCode: Int, data: Data)
  {
    var request = URLRequest(url: url)
    request.httpMethod = method
    request.httpBody = body
    for (key, value) in headers {
      request.setValue(value, forHTTPHeaderField: key)
    }
    let (data, response) = try await session.data(for: request)
    guard let http = response as? HTTPURLResponse else {
      throw AudioEngineError.invalidServerResponse(reason: "Non-HTTP response")
    }
    return (http.statusCode, data)
  }

  func openSseStream(url: URL, headers: [String: String], body: Data)
    -> AsyncThrowingStream<Data, Error>
  {
    let activeSession = session
    return AsyncThrowingStream { continuation in
      let task = Task {
        do {
          var request = URLRequest(url: url)
          request.httpMethod = "POST"
          request.httpBody = body
          request.setValue("application/json", forHTTPHeaderField: "Content-Type")
          request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
          for (key, value) in headers {
            request.setValue(value, forHTTPHeaderField: key)
          }
          let (bytes, response) = try await activeSession.bytes(for: request)
          guard let http = response as? HTTPURLResponse else {
            throw AudioEngineError.invalidServerResponse(reason: "Missing HTTP response")
          }
          if http.statusCode != 200 {
            throw Self.mapStatusError(http.statusCode)
          }
          var chunk = Data()
          for try await byte in bytes {
            chunk.append(byte)
            if byte == 0x0A {
              continuation.yield(chunk)
              chunk.removeAll(keepingCapacity: true)
            }
          }
          if !chunk.isEmpty { continuation.yield(chunk) }
          continuation.finish()
        } catch {
          continuation.finish(throwing: error)
        }
      }
      continuation.onTermination = { _ in task.cancel() }
    }
  }

  private static func mapStatusError(_ statusCode: Int) -> AudioEngineError {
    switch statusCode {
    case 402: return .quotaExhaustedUpgradeRequired
    case 403: return .tierUpgradeRequired
    case 429: return .dailyFupExceeded
    default:
      return .httpError(
        statusCode: statusCode,
        errorCode: "HTTP_\(statusCode)",
        message: "Server rejected stream",
        traceId: ""
      )
    }
  }
}

actor LoopbackAudioDataTransport: AudioDataTransport {
  private let session: URLSession
  private let accessTokenProvider: any AccessTokenProviding

  init(accessTokenProvider: any AccessTokenProviding) {
    let config = URLSessionConfiguration.ephemeral
    config.waitsForConnectivity = false
    self.session = URLSession(configuration: config)
    self.accessTokenProvider = accessTokenProvider
  }

  func downloadAudio(url: URL) async throws -> Data {
    var request = URLRequest(url: url)
    let token = await accessTokenProvider.currentAccessToken()
    if !token.isEmpty {
      request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    }
    let (data, response) = try await session.data(for: request)
    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
      throw AudioEngineError.audioDownloadFailed(reason: "Non-2xx audio download response")
    }
    return data
  }
}

actor AuthenticatedPinnedAudioTransport: AudioDataTransport {
  private let session: URLSession
  private let accessTokenProvider: any AccessTokenProviding

  init(
    evaluator: SpkiPinningEvaluator,
    region: RegionCode,
    accessTokenProvider: any AccessTokenProviding
  ) {
    let config = URLSessionConfiguration.ephemeral
    config.tlsMinimumSupportedProtocolVersion = .TLSv13
    let delegate = SpkiPinnedSessionDelegate(evaluator: evaluator, region: region)
    self.session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
    self.accessTokenProvider = accessTokenProvider
  }

  func downloadAudio(url: URL) async throws -> Data {
    var request = URLRequest(url: url)
    let token = await accessTokenProvider.currentAccessToken()
    if !token.isEmpty {
      request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
    }
    let (data, response) = try await session.data(for: request)
    guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode) else {
      throw AudioEngineError.audioDownloadFailed(reason: "Non-2xx audio download response")
    }
    return data
  }
}
