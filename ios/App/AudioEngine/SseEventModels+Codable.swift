import Foundation
import SharedKit

public struct WindowPausedEvent: Codable, Sendable, Equatable {
  public let resumeCursor: ResumeCursorWire
  public let controllerEpoch: Int
  public let demandRevision: Int
  public let bufferedAudioSec: Int
  public let emittedUtteranceCount: Int
  public let remainingUtteranceCount: Int

  public init(
    resumeCursor: ResumeCursorWire,
    controllerEpoch: Int = 1,
    demandRevision: Int = 1,
    bufferedAudioSec: Int,
    emittedUtteranceCount: Int,
    remainingUtteranceCount: Int
  ) {
    self.resumeCursor = resumeCursor
    self.controllerEpoch = max(1, controllerEpoch)
    self.demandRevision = max(1, demandRevision)
    self.bufferedAudioSec = max(0, bufferedAudioSec)
    self.emittedUtteranceCount = max(0, emittedUtteranceCount)
    self.remainingUtteranceCount = max(0, remainingUtteranceCount)
  }

  enum CodingKeys: String, CodingKey {
    case resumeCursor = "resume_cursor"
    case controllerEpoch = "controller_epoch"
    case demandRevision = "demand_revision"
    case bufferedAudioSec = "buffered_audio_sec"
    case emittedUtteranceCount = "emitted_utterance_count"
    case remainingUtteranceCount = "remaining_utterance_count"
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    let cursor = try container.decode(ResumeCursorWire.self, forKey: .resumeCursor)
    let epoch =
      try container.decodeIfPresent(Int.self, forKey: .controllerEpoch) ?? cursor.controllerEpoch
    let revision =
      try container.decodeIfPresent(Int.self, forKey: .demandRevision) ?? cursor.demandRevision
    let bufferedSec: Int
    if let intSec = try? container.decode(Int.self, forKey: .bufferedAudioSec) {
      bufferedSec = intSec
    } else {
      let dblSec = try container.decode(Double.self, forKey: .bufferedAudioSec)
      bufferedSec = Int(dblSec.rounded(.down))
    }
    let emitted = try container.decode(Int.self, forKey: .emittedUtteranceCount)
    let remaining = try container.decode(Int.self, forKey: .remainingUtteranceCount)
    self.init(
      resumeCursor: cursor,
      controllerEpoch: epoch,
      demandRevision: revision,
      bufferedAudioSec: bufferedSec,
      emittedUtteranceCount: emitted,
      remainingUtteranceCount: remaining
    )
  }
}

public struct MeteringCheckpointEvent: Codable, Sendable, Equatable {
  public let remainingMc: Int
  public let deltaMc: Int
  public let billedDurationMs: Int
  public let billedStandardDurationMs: Int
  public let remainingQuotaMs: Int
  public let stage: String?
  public let controllerEpoch: Int
  public let demandRevision: Int

  public init(
    billedStandardDurationMs: Int,
    remainingQuotaMs: Int,
    remainingMc: Int? = nil,
    deltaMc: Int = 0,
    billedDurationMs: Int? = nil,
    stage: String? = nil,
    controllerEpoch: Int = 1,
    demandRevision: Int = 1
  ) {
    let resolvedMc = max(0, remainingMc ?? remainingQuotaMs)
    let resolvedBilled = max(0, billedDurationMs ?? billedStandardDurationMs)
    self.remainingMc = resolvedMc
    self.deltaMc = max(0, deltaMc)
    self.billedDurationMs = resolvedBilled
    self.billedStandardDurationMs = max(0, billedStandardDurationMs)
    self.remainingQuotaMs = max(0, remainingQuotaMs)
    self.stage = stage
    self.controllerEpoch = max(1, controllerEpoch)
    self.demandRevision = max(1, demandRevision)
  }

  enum CodingKeys: String, CodingKey {
    case remainingMc = "remaining_mc"
    case deltaMc = "delta_mc"
    case billedDurationMs = "billed_duration_ms"
    case billedStandardDurationMs = "billed_standard_duration_ms"
    case remainingQuotaMs = "remaining_quota_ms"
    case stage
    case controllerEpoch = "controller_epoch"
    case demandRevision = "demand_revision"
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    let rawRemainingMc = try container.decodeIfPresent(Int.self, forKey: .remainingMc)
    let quotaMs = try container.decodeIfPresent(Int.self, forKey: .remainingQuotaMs)
    guard rawRemainingMc != nil || quotaMs != nil else {
      throw DecodingError.keyNotFound(
        CodingKeys.remainingMc,
        DecodingError.Context(
          codingPath: decoder.codingPath,
          debugDescription: "Missing remaining_mc / remaining_quota_ms"
        ))
    }
    let billedMs = try container.decodeIfPresent(Int.self, forKey: .billedDurationMs)
    let stdMs = try container.decodeIfPresent(Int.self, forKey: .billedStandardDurationMs)
    self.init(
      billedStandardDurationMs: Self.firstPresent(stdMs, fallback: billedMs),
      remainingQuotaMs: Self.firstPresent(quotaMs, fallback: rawRemainingMc),
      remainingMc: Self.firstPresent(rawRemainingMc, fallback: quotaMs),
      deltaMc: try container.decodeIfPresent(Int.self, forKey: .deltaMc) ?? 0,
      billedDurationMs: Self.firstPresent(billedMs, fallback: stdMs),
      stage: try container.decodeIfPresent(String.self, forKey: .stage),
      controllerEpoch: try container.decodeIfPresent(Int.self, forKey: .controllerEpoch) ?? 1,
      demandRevision: try container.decodeIfPresent(Int.self, forKey: .demandRevision) ?? 1
    )
  }

  private static func firstPresent(_ primary: Int?, fallback: Int?) -> Int {
    if let primary { return primary }
    if let fallback { return fallback }
    return 0
  }
}

public struct QuotaExhaustedHandoverEvent: Codable, Sendable, Equatable {
  public let completedUtteranceSeq: Int
  public let remainingMc: Int
  public let remainingQuotaMs: Int
  public let controllerEpoch: Int
  public let demandRevision: Int
  public let handoverUnits: [HandoverUnit]

  public init(
    completedUtteranceSeq: Int,
    remainingQuotaMs: Int = 0,
    remainingMc: Int? = nil,
    controllerEpoch: Int = 1,
    demandRevision: Int = 1,
    handoverUnits: [HandoverUnit]
  ) {
    self.completedUtteranceSeq = max(0, completedUtteranceSeq)
    self.remainingMc = max(0, remainingMc ?? remainingQuotaMs)
    self.remainingQuotaMs = max(0, remainingQuotaMs)
    self.controllerEpoch = max(1, controllerEpoch)
    self.demandRevision = max(1, demandRevision)
    self.handoverUnits = handoverUnits
  }

  enum CodingKeys: String, CodingKey {
    case completedUtteranceSeq = "completed_utterance_seq"
    case remainingMc = "remaining_mc"
    case remainingQuotaMs = "remaining_quota_ms"
    case controllerEpoch = "controller_epoch"
    case demandRevision = "demand_revision"
    case handoverUnits = "handover_units"
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    let seq = try container.decode(Int.self, forKey: .completedUtteranceSeq)
    let rawRemainingMc = try container.decodeIfPresent(Int.self, forKey: .remainingMc)
    let quotaMs = try container.decodeIfPresent(Int.self, forKey: .remainingQuotaMs)
    guard rawRemainingMc != nil || quotaMs != nil else {
      throw DecodingError.keyNotFound(
        CodingKeys.remainingMc,
        DecodingError.Context(
          codingPath: decoder.codingPath,
          debugDescription: "Missing remaining_mc / remaining_quota_ms"
        ))
    }
    let resolvedMc = rawRemainingMc ?? quotaMs ?? 0
    let resolvedQuotaMs = quotaMs ?? rawRemainingMc ?? 0
    let epoch = try container.decodeIfPresent(Int.self, forKey: .controllerEpoch) ?? 1
    let revision = try container.decodeIfPresent(Int.self, forKey: .demandRevision) ?? 1
    let units = try container.decode([HandoverUnit].self, forKey: .handoverUnits)
    self.init(
      completedUtteranceSeq: seq,
      remainingQuotaMs: resolvedQuotaMs,
      remainingMc: resolvedMc,
      controllerEpoch: epoch,
      demandRevision: revision,
      handoverUnits: units
    )
  }
}
