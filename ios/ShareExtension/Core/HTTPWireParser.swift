import Foundation

public struct ParsedHTTPHead: Sendable, Equatable {
  public let statusCode: Int
  public let headers: [String: String]
  public let bodyPrefix: Data
  public let isChunked: Bool

  public init(statusCode: Int, headers: [String: String], bodyPrefix: Data, isChunked: Bool) {
    self.statusCode = statusCode
    self.headers = headers
    self.bodyPrefix = bodyPrefix
    self.isChunked = isChunked
  }
}

public enum HTTPWireParser {
  private static let headerDelimiter = Data([0x0D, 0x0A, 0x0D, 0x0A])

  public static func parseHead(from buffer: Data) throws -> ParsedHTTPHead? {
    guard let range = buffer.range(of: headerDelimiter) else {
      return nil
    }
    let headerData = buffer.subdata(in: buffer.startIndex..<range.lowerBound)
    let bodyPrefix = buffer.subdata(in: range.upperBound..<buffer.endIndex)
    guard
      let headerText = String(data: headerData, encoding: .utf8)
        ?? String(data: headerData, encoding: .isoLatin1)
    else {
      throw OutboundSecurityError.transportFailure(reason: "Invalid HTTP response header encoding")
    }

    let lines = headerText.components(separatedBy: "\r\n")
    guard let statusLine = lines.first else {
      throw OutboundSecurityError.transportFailure(reason: "Missing HTTP status line")
    }
    let statusParts = statusLine.split(separator: " ", maxSplits: 2)
    guard statusParts.count >= 2, let statusCode = Int(statusParts[1]) else {
      throw OutboundSecurityError.transportFailure(reason: "Malformed HTTP status line")
    }

    var headers: [String: String] = [:]
    for line in lines.dropFirst() {
      guard let colon = line.firstIndex(of: ":") else { continue }
      let name = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
      let value = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
      if let existing = headers[name] {
        headers[name] = "\(existing), \(value)"
      } else {
        headers[name] = value
      }
    }

    let transferEncoding = headers["transfer-encoding"]?.lowercased() ?? ""
    let isChunked = transferEncoding.contains("chunked")
    return ParsedHTTPHead(
      statusCode: statusCode,
      headers: headers,
      bodyPrefix: bodyPrefix,
      isChunked: isChunked
    )
  }

  public static func buildGETRequestData(
    ticket: PinnedEndpointTicket, extraHeaders: [String: String]
  )
    -> Data
  {
    let pathAndQuery = buildRequestTarget(from: ticket.originalURL)
    let defaultPort = ticket.scheme == "https" ? 443 : 80
    let hostHeader =
      Int(ticket.port) == defaultPort
      ? ticket.originalHost
      : "\(ticket.originalHost):\(ticket.port)"

    var lines = [
      "GET \(pathAndQuery) HTTP/1.1",
      "Host: \(hostHeader)",
      "Accept: text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8",
      "Accept-Encoding: identity",
      "Connection: close",
    ]
    for (key, value) in extraHeaders {
      let cleanKey = key.replacingOccurrences(of: "\r", with: "").replacingOccurrences(
        of: "\n", with: "")
      let cleanVal = value.replacingOccurrences(of: "\r", with: "").replacingOccurrences(
        of: "\n", with: "")
      let lower = cleanKey.lowercased()
      if lower != "host" && lower != "accept-encoding" && lower != "connection" {
        lines.append("\(cleanKey): \(cleanVal)")
      }
    }
    lines.append("")
    lines.append("")
    return Data(lines.joined(separator: "\r\n").utf8)
  }

  private static func buildRequestTarget(from url: URL) -> String {
    guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
      return "/"
    }
    let path = components.percentEncodedPath.isEmpty ? "/" : components.percentEncodedPath
    if let query = components.percentEncodedQuery, !query.isEmpty {
      return "\(path)?\(query)"
    }
    return path
  }
}

public struct ChunkedBodyDecoder: Sendable {
  private static let crlf = Data([0x0D, 0x0A])
  private var buffer = Data()
  private var expectedChunkRemaining: Int?
  public private(set) var isFinished = false

  public init() {}

  public mutating func append(_ data: Data) throws -> Data {
    guard !isFinished else { return Data() }
    buffer.append(data)
    var output = Data()

    while !isFinished {
      if let remaining = expectedChunkRemaining {
        if remaining == 0 {
          guard buffer.count >= 2 else { break }
          buffer.removeFirst(2)
          expectedChunkRemaining = nil
          continue
        }
        guard !buffer.isEmpty else { break }
        let take = min(remaining, buffer.count)
        output.append(buffer.prefix(take))
        buffer.removeFirst(take)
        expectedChunkRemaining = remaining - take
      } else {
        guard let lineEnd = buffer.range(of: Self.crlf) else { break }
        let sizeData = buffer.subdata(in: buffer.startIndex..<lineEnd.lowerBound)
        buffer.removeSubrange(buffer.startIndex..<lineEnd.upperBound)
        guard
          let sizeLine = String(data: sizeData, encoding: .ascii)?
            .split(separator: ";", maxSplits: 1).first?
            .trimmingCharacters(in: .whitespaces),
          let chunkSize = Int(sizeLine, radix: 16), chunkSize >= 0
        else {
          throw OutboundSecurityError.transportFailure(reason: "Malformed HTTP chunk size")
        }
        if chunkSize == 0 {
          isFinished = true
          break
        }
        expectedChunkRemaining = chunkSize
      }
    }
    return output
  }
}
