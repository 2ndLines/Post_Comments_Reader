import Foundation

public struct PinnedTransportStream: Sendable {
  public let statusCode: Int
  public let headers: [String: String]
  public let bodyStream: AsyncThrowingStream<Data, Error>

  public init(
    statusCode: Int,
    headers: [String: String],
    bodyStream: AsyncThrowingStream<Data, Error>
  ) {
    self.statusCode = statusCode
    self.headers = headers
    self.bodyStream = bodyStream
  }
}

public protocol PinnedEndpointTransporting: Sendable {
  func sendGET(
    ticket: PinnedEndpointTicket,
    headers: [String: String],
    timeoutMs: Int
  ) async throws -> PinnedTransportStream
}

public struct BoundedHTTPResponse: Sendable, Equatable {
  public let statusCode: Int
  public let headers: [String: String]
  public let body: Data
  public let finalTicket: PinnedEndpointTicket
  public let redirectCount: Int

  public init(
    statusCode: Int,
    headers: [String: String],
    body: Data,
    finalTicket: PinnedEndpointTicket,
    redirectCount: Int
  ) {
    self.statusCode = statusCode
    self.headers = headers
    self.body = body
    self.finalTicket = finalTicket
    self.redirectCount = redirectCount
  }
}

public struct BoundedHTTPClient: Sendable {
  private let config: IngestionRuntimeConfig
  private let urlValidator: OutboundURLSecurityValidator
  private let transport: any PinnedEndpointTransporting

  public init(
    config: IngestionRuntimeConfig = IngestionRuntimeConfig(),
    urlValidator: OutboundURLSecurityValidator = OutboundURLSecurityValidator(),
    transport: any PinnedEndpointTransporting = NWConnectionPinnedTransport()
  ) {
    self.config = config
    self.urlValidator = urlValidator
    self.transport = transport
  }

  public func fetch(url: URL, headers: [String: String] = [:]) async throws -> BoundedHTTPResponse {
    let deadline = ContinuousClock.now + .milliseconds(config.extGrabTimeoutMs)
    var currentURL = url
    var redirectCount = 0

    while true {
      let remainingMs = remainingMilliseconds(until: deadline)
      guard remainingMs > 0 else {
        throw OutboundSecurityError.requestTimedOut(timeoutMs: config.extGrabTimeoutMs)
      }

      let ticket = try await urlValidator.validateAndIssueTicket(for: currentURL)
      let streamResponse = try await executeWithDeadline(
        deadline: deadline,
        timeoutMs: config.extGrabTimeoutMs
      ) {
        try await self.transport.sendGET(
          ticket: ticket,
          headers: headers,
          timeoutMs: remainingMs
        )
      }

      if isRedirectStatus(streamResponse.statusCode) {
        guard redirectCount < config.nRedirMax else {
          throw OutboundSecurityError.redirectLimitExceeded(maxRedirects: config.nRedirMax)
        }
        guard let location = headerValue("location", in: streamResponse.headers),
          let nextURL = URL(string: location, relativeTo: currentURL)?.absoluteURL
        else {
          throw OutboundSecurityError.transportFailure(
            reason: "Missing or invalid redirect Location")
        }
        currentURL = nextURL
        redirectCount += 1
        continue
      }

      let bodyData = try await readBoundedBody(
        streamResponse: streamResponse,
        deadline: deadline
      )
      return BoundedHTTPResponse(
        statusCode: streamResponse.statusCode,
        headers: streamResponse.headers,
        body: bodyData,
        finalTicket: ticket,
        redirectCount: redirectCount
      )
    }
  }

  private func readBoundedBody(
    streamResponse: PinnedTransportStream,
    deadline: ContinuousClock.Instant
  ) async throws -> Data {
    if let contentLenStr = headerValue("content-length", in: streamResponse.headers),
      let declaredBytes = Int(contentLenStr.trimmingCharacters(in: .whitespaces)),
      declaredBytes > config.bMaxBytes
    {
      throw OutboundSecurityError.responseSizeLimitExceeded(maxBytes: config.bMaxBytes)
    }

    let maxBytes = config.bMaxBytes
    let totalTimeoutMs = config.extGrabTimeoutMs
    return try await executeWithDeadline(deadline: deadline, timeoutMs: totalTimeoutMs) {
      var buffer = Data()
      for try await chunk in streamResponse.bodyStream {
        try Task.checkCancellation()
        if buffer.count + chunk.count > maxBytes {
          throw OutboundSecurityError.responseSizeLimitExceeded(maxBytes: maxBytes)
        }
        buffer.append(chunk)
      }
      return buffer
    }
  }

  private func executeWithDeadline<T: Sendable>(
    deadline: ContinuousClock.Instant,
    timeoutMs: Int,
    operation: @escaping @Sendable () async throws -> T
  ) async throws -> T {
    try await withThrowingTaskGroup(of: T.self) { group in
      group.addTask {
        try await operation()
      }
      group.addTask {
        try await Task.sleep(until: deadline, clock: .continuous)
        throw OutboundSecurityError.requestTimedOut(timeoutMs: timeoutMs)
      }
      guard let first = try await group.next() else {
        throw OutboundSecurityError.requestTimedOut(timeoutMs: timeoutMs)
      }
      group.cancelAll()
      return first
    }
  }

  private func remainingMilliseconds(until deadline: ContinuousClock.Instant) -> Int {
    let duration = ContinuousClock.now.duration(to: deadline)
    let comps = duration.components
    let milliseconds = Int(comps.seconds * 1000) + Int(comps.attoseconds / 1_000_000_000_000_000)
    return max(0, milliseconds)
  }

  private func isRedirectStatus(_ code: Int) -> Bool {
    [301, 302, 303, 307, 308].contains(code)
  }

  private func headerValue(_ key: String, in headers: [String: String]) -> String? {
    let lower = key.lowercased()
    return headers.first(where: { $0.key.lowercased() == lower })?.value
  }
}
