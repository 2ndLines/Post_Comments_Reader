import Foundation

public struct AudioDescriptor: Codable, Sendable, Equatable {
  public let streamUrl: String
  public let durationMs: Int
  public let audioSha256: String

  public init(streamUrl: String, durationMs: Int, audioSha256: String) {
    self.streamUrl = streamUrl
    self.durationMs = durationMs
    self.audioSha256 = audioSha256
  }

  enum CodingKeys: String, CodingKey {
    case streamUrl = "stream_url"
    case durationMs = "duration_ms"
    case audioSha256 = "audio_sha256"
  }
}
