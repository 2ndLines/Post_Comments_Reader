import Foundation

public struct AudioDescriptor: Codable, Sendable, Equatable {
  public let streamUrl: String
  public let durationMs: Int
  public let audioSha256: String
  public let audioBytes: Int?
  public let audioCodecProfile: String?
  public let serverTextSha256: String?

  public var audioDurationMs: Int { durationMs }

  public init(
    streamUrl: String,
    durationMs: Int,
    audioSha256: String,
    audioBytes: Int? = nil,
    audioCodecProfile: String? = nil,
    serverTextSha256: String? = nil
  ) {
    self.streamUrl = streamUrl
    self.durationMs = durationMs
    self.audioSha256 = audioSha256
    self.audioBytes = audioBytes
    self.audioCodecProfile = audioCodecProfile
    self.serverTextSha256 = serverTextSha256
  }

  enum CodingKeys: String, CodingKey {
    case streamUrl = "stream_url"
    case durationMs = "duration_ms"
    case audioDurationMs = "audio_duration_ms"
    case audioSha256 = "audio_sha256"
    case audioBytes = "audio_bytes"
    case audioCodecProfile = "audio_codec_profile"
    case serverTextSha256 = "server_text_sha256"
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    self.streamUrl = try container.decode(String.self, forKey: .streamUrl)
    if let convergedMs = try container.decodeIfPresent(Int.self, forKey: .audioDurationMs) {
      self.durationMs = convergedMs
    } else {
      self.durationMs = try container.decode(Int.self, forKey: .durationMs)
    }
    self.audioSha256 = try container.decode(String.self, forKey: .audioSha256)
    self.audioBytes = try container.decodeIfPresent(Int.self, forKey: .audioBytes)
    self.audioCodecProfile = try container.decodeIfPresent(String.self, forKey: .audioCodecProfile)
    self.serverTextSha256 = try container.decodeIfPresent(String.self, forKey: .serverTextSha256)
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(streamUrl, forKey: .streamUrl)
    try container.encode(durationMs, forKey: .durationMs)
    try container.encode(durationMs, forKey: .audioDurationMs)
    try container.encode(audioSha256, forKey: .audioSha256)
    try container.encodeIfPresent(audioBytes, forKey: .audioBytes)
    try container.encodeIfPresent(audioCodecProfile, forKey: .audioCodecProfile)
    try container.encodeIfPresent(serverTextSha256, forKey: .serverTextSha256)
  }
}
