import Foundation
import Network

private typealias ReceiveCompletion =
  @Sendable (Data?, NWConnection.ContentContext?, Bool, NWError?)
  -> Void

private actor PinnedConnectionActor {
  private let connection: NWConnection
  private let queue = DispatchQueue(label: "com.pcr.ingest.pinned-socket")
  private var readyContinuation: CheckedContinuation<Void, Error>?
  private var hasFinishedReady = false

  init(ticket: PinnedEndpointTicket) throws {
    guard let nwPort = NWEndpoint.Port(rawValue: ticket.port) else {
      throw OutboundSecurityError.disallowedPort(Int(ticket.port))
    }
    let tcpOptions = NWProtocolTCP.Options()
    let parameters: NWParameters
    if ticket.scheme == "https" {
      let tlsOptions = NWProtocolTLS.Options()
      ticket.originalHost.withCString { cHost in
        sec_protocol_options_set_tls_server_name(tlsOptions.securityProtocolOptions, cHost)
      }
      parameters = NWParameters(tls: tlsOptions, tcp: tcpOptions)
    } else {
      parameters = NWParameters(tls: nil, tcp: tcpOptions)
    }

    let endpoint = NWEndpoint.hostPort(host: NWEndpoint.Host(ticket.pinnedIPAddress), port: nwPort)
    self.connection = NWConnection(to: endpoint, using: parameters)
  }

  func connect() async throws {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      readyContinuation = continuation
      connection.stateUpdateHandler = { [weak self] state in
        guard let self else { return }
        Task {
          await self.handleStateChange(state)
        }
      }
      connection.start(queue: queue)
    }
  }

  private func handleStateChange(_ state: NWConnection.State) {
    guard !hasFinishedReady, let continuation = readyContinuation else { return }
    switch state {
    case .ready:
      hasFinishedReady = true
      readyContinuation = nil
      continuation.resume()
    case .failed(let err):
      hasFinishedReady = true
      readyContinuation = nil
      continuation.resume(
        throwing: OutboundSecurityError.transportFailure(reason: err.localizedDescription))
    case .cancelled:
      hasFinishedReady = true
      readyContinuation = nil
      continuation.resume(
        throwing: OutboundSecurityError.transportFailure(reason: "Connection cancelled"))
    default:
      break
    }
  }

  func send(_ data: Data) async throws {
    try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
      connection.send(
        content: data,
        completion: .contentProcessed { error in
          if let error {
            continuation.resume(
              throwing: OutboundSecurityError.transportFailure(reason: error.localizedDescription))
          } else {
            continuation.resume()
          }
        })
    }
  }

  func receiveNextChunk() async throws -> (data: Data?, isComplete: Bool) {
    try await withCheckedThrowingContinuation { continuation in
      let handler: ReceiveCompletion = { chunk, _, done, err in
        if let err {
          continuation.resume(
            throwing: OutboundSecurityError.transportFailure(reason: err.localizedDescription))
        } else {
          continuation.resume(returning: (chunk, done))
        }
      }
      connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536, completion: handler)
    }
  }

  func close() {
    if !hasFinishedReady, let continuation = readyContinuation {
      hasFinishedReady = true
      readyContinuation = nil
      continuation.resume(
        throwing: OutboundSecurityError.transportFailure(reason: "Connection closed"))
    }
    connection.cancel()
  }
}

/// Production NWConnection transport connecting strictly to pre-validated PinnedEndpointTicket IP
/// while keeping originalHost for TLS SNI and certificate verification.
public struct NWConnectionPinnedTransport: PinnedEndpointTransporting {
  private static let maxHeaderBytes = 65_536

  public init() {}

  public func sendGET(
    ticket: PinnedEndpointTicket,
    headers: [String: String],
    timeoutMs: Int
  ) async throws -> PinnedTransportStream {
    let session = try PinnedConnectionActor(ticket: ticket)
    return try await withTaskCancellationHandler {
      do {
        try await session.connect()
        let requestBytes = HTTPWireParser.buildGETRequestData(ticket: ticket, extraHeaders: headers)
        try await session.send(requestBytes)
        let (head, hitEOF) = try await readResponseHead(session: session)
        let bodyStream = makeBodyStream(session: session, head: head, initialEOF: hitEOF)
        return PinnedTransportStream(
          statusCode: head.statusCode,
          headers: head.headers,
          bodyStream: bodyStream
        )
      } catch {
        await session.close()
        throw error
      }
    } onCancel: {
      Task { await session.close() }
    }
  }

  private func readResponseHead(session: PinnedConnectionActor) async throws -> (
    ParsedHTTPHead, Bool
  ) {
    var headBuffer = Data()
    while true {
      let (chunk, isComplete) = try await session.receiveNextChunk()
      if let chunk, !chunk.isEmpty {
        headBuffer.append(chunk)
        if headBuffer.count > Self.maxHeaderBytes {
          throw OutboundSecurityError.transportFailure(reason: "HTTP response headers too large")
        }
        if let parsed = try HTTPWireParser.parseHead(from: headBuffer) {
          return (parsed, isComplete)
        }
      }
      if isComplete {
        throw OutboundSecurityError.transportFailure(reason: "Incomplete HTTP response head")
      }
    }
  }

  private func makeBodyStream(
    session: PinnedConnectionActor,
    head: ParsedHTTPHead,
    initialEOF: Bool
  ) -> AsyncThrowingStream<Data, Error> {
    AsyncThrowingStream { continuation in
      let readerTask = Task {
        defer { Task { await session.close() } }
        do {
          try await streamBodyChunks(
            session: session, head: head, initialEOF: initialEOF, continuation: continuation)
          continuation.finish()
        } catch {
          continuation.finish(throwing: error)
        }
      }
      continuation.onTermination = { _ in
        readerTask.cancel()
        Task { await session.close() }
      }
    }
  }

  private func streamBodyChunks(
    session: PinnedConnectionActor,
    head: ParsedHTTPHead,
    initialEOF: Bool,
    continuation: AsyncThrowingStream<Data, Error>.Continuation
  ) async throws {
    var chunkDecoder = ChunkedBodyDecoder()
    if try emitChunk(
      head.bodyPrefix, isChunked: head.isChunked, decoder: &chunkDecoder, continuation: continuation
    )
      || initialEOF
    {
      return
    }
    while !Task.isCancelled {
      let (chunk, isComplete) = try await session.receiveNextChunk()
      if let chunk, !chunk.isEmpty {
        if try emitChunk(
          chunk, isChunked: head.isChunked, decoder: &chunkDecoder, continuation: continuation)
        {
          return
        }
      }
      if isComplete { return }
    }
  }

  private func emitChunk(
    _ data: Data,
    isChunked: Bool,
    decoder: inout ChunkedBodyDecoder,
    continuation: AsyncThrowingStream<Data, Error>.Continuation
  ) throws -> Bool {
    guard !data.isEmpty else { return false }
    if isChunked {
      let decoded = try decoder.append(data)
      if !decoded.isEmpty { continuation.yield(decoded) }
      return decoder.isFinished
    }
    continuation.yield(data)
    return false
  }
}
