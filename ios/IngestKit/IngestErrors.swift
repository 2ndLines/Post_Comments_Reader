import Foundation

public enum IngestError: Error, Sendable, Equatable {
  case backgroundExecutionForbidden
  case extractionCancelled
  case invalidWebContent
  case onDeviceRecognitionUnavailable(localeIdentifier: String)
  case asrRecognitionFailed(reason: String)
}

public struct PendingGrabTask: Codable, Sendable, Equatable {
  public let url: URL
  public let sourceDomain: String

  public init(url: URL, sourceDomain: String) {
    self.url = url
    self.sourceDomain = sourceDomain
  }
}

public struct HTTPCookiePayload: Codable, Sendable, Equatable {
  public let name: String
  public let value: String
  public let domain: String
  public let path: String
  public let isSecure: Bool
  public let isHTTPOnly: Bool

  public init(
    name: String,
    value: String,
    domain: String,
    path: String,
    isSecure: Bool,
    isHTTPOnly: Bool
  ) {
    self.name = name
    self.value = value
    self.domain = domain
    self.path = path
    self.isSecure = isSecure
    self.isHTTPOnly = isHTTPOnly
  }
}
