import Foundation

/// Parameterized runtime thresholds aligned with contracts/runtime_params.default.json
/// and contracts/slo_gates_config.json.
public struct AudioRuntimeConfig: Sendable, Equatable {
  public let nBrief: Int
  public let tHedgeMs: Int
  public let tTtsTimeoutMs: Int
  public let tUttMaxSec: Int
  public let tSilMaxMs: Int
  public let targetLoudnessLufs: Double
  public let maxTruePeakDbtp: Double
  public let pauseTurnMs: Int
  public let pauseTopicMs: Int
  public let pauseNarrativeMs: Int
  public let audioLruMaxBytes: Int64
  public let unbookmarkedRetentionDays: Int
  public let audioPreloadBufferSec: Double
  public let prevGuardSec: Double
  public let rewindStepSec: Double
  public let tuningWaitEarconThresholdMs: Int
  public let hedgedFailoverSwitchMaxMs: Double
  public let maxReconnectAttempts: Int
  public let minOfflineInfoGraphemes: Int
  public let lowWaterBufferSec: Double
  public let pauseAbortTimeoutSec: Double

  public init(
    nBrief: Int = 3,
    tHedgeMs: Int = 650,
    tTtsTimeoutMs: Int = 1000,
    tUttMaxSec: Int = 45,
    tSilMaxMs: Int = 1200,
    targetLoudnessLufs: Double = -16.0,
    maxTruePeakDbtp: Double = -1.0,
    pauseTurnMs: Int = 200,
    pauseTopicMs: Int = 350,
    pauseNarrativeMs: Int = 550,
    audioLruMaxBytes: Int64 = 104_857_600,
    unbookmarkedRetentionDays: Int = 30,
    audioPreloadBufferSec: Double = 10.0,
    prevGuardSec: Double = 3.0,
    rewindStepSec: Double = 15.0,
    tuningWaitEarconThresholdMs: Int = 500,
    hedgedFailoverSwitchMaxMs: Double = 50.0,
    maxReconnectAttempts: Int = 3,
    minOfflineInfoGraphemes: Int = 4,
    lowWaterBufferSec: Double = 8.0,
    pauseAbortTimeoutSec: Double = 20.0
  ) {
    self.nBrief = max(1, nBrief)
    self.tHedgeMs = max(50, tHedgeMs)
    self.tTtsTimeoutMs = max(self.tHedgeMs + 1, tTtsTimeoutMs)
    self.tUttMaxSec = max(5, tUttMaxSec)
    self.tSilMaxMs = max(200, tSilMaxMs)
    self.targetLoudnessLufs = targetLoudnessLufs
    self.maxTruePeakDbtp = maxTruePeakDbtp
    self.pauseTurnMs = max(50, pauseTurnMs)
    self.pauseTopicMs = max(50, pauseTopicMs)
    self.pauseNarrativeMs = max(50, pauseNarrativeMs)
    self.audioLruMaxBytes = min(104_857_600, max(1, audioLruMaxBytes))
    self.unbookmarkedRetentionDays = max(1, unbookmarkedRetentionDays)
    self.audioPreloadBufferSec = max(2.0, audioPreloadBufferSec)
    self.prevGuardSec = max(1.0, prevGuardSec)
    self.rewindStepSec = max(5.0, rewindStepSec)
    self.tuningWaitEarconThresholdMs = max(50, tuningWaitEarconThresholdMs)
    self.hedgedFailoverSwitchMaxMs = max(1.0, hedgedFailoverSwitchMaxMs)
    self.maxReconnectAttempts = max(0, maxReconnectAttempts)
    self.minOfflineInfoGraphemes = max(2, minOfflineInfoGraphemes)
    self.lowWaterBufferSec = max(0.5, lowWaterBufferSec)
    self.pauseAbortTimeoutSec = max(0.5, pauseAbortTimeoutSec)
  }

  public static func loadFromContractJson(_ data: Data) throws -> AudioRuntimeConfig {
    let raw = try JSONDecoder().decode(ContractRuntimeParamsDocument.self, from: data)
    return AudioRuntimeConfig(
      nBrief: raw.selection.nBrief,
      tHedgeMs: raw.synthesis.tHedgeMs,
      tTtsTimeoutMs: raw.synthesis.tTtsTimeoutMs,
      tUttMaxSec: raw.synthesis.tUttMaxSec,
      tSilMaxMs: raw.synthesis.tSilMaxMs,
      targetLoudnessLufs: raw.synthesis.targetLoudnessLufs,
      maxTruePeakDbtp: raw.synthesis.maxTruePeakDbtp,
      pauseTurnMs: raw.synthesis.pauseTurnMs,
      pauseTopicMs: raw.synthesis.pauseTopicMs,
      pauseNarrativeMs: raw.synthesis.pauseNarrativeMs,
      audioLruMaxBytes: raw.clientLimits.audioLruMaxBytes,
      unbookmarkedRetentionDays: raw.clientLimits.unbookmarkedRetentionDays,
      audioPreloadBufferSec: raw.clientLimits.audioPreloadBufferSec,
      prevGuardSec: raw.clientLimits.prevGuardSec,
      rewindStepSec: raw.clientLimits.rewindStepSec,
      lowWaterBufferSec: raw.clientLimits.lowWaterBufferSec ?? 8.0,
      pauseAbortTimeoutSec: raw.clientLimits.pauseAbortTimeoutSec ?? 20.0
    )
  }
}

private struct ContractSelectionParams: Decodable {
  let nBrief: Int
  enum CodingKeys: String, CodingKey { case nBrief = "n_brief" }
}

private struct ContractSynthesisParams: Decodable {
  let tHedgeMs: Int
  let tTtsTimeoutMs: Int
  let tUttMaxSec: Int
  let tSilMaxMs: Int
  let targetLoudnessLufs: Double
  let maxTruePeakDbtp: Double
  let pauseTurnMs: Int
  let pauseTopicMs: Int
  let pauseNarrativeMs: Int

  enum CodingKeys: String, CodingKey {
    case tHedgeMs = "t_hedge_ms"
    case tTtsTimeoutMs = "t_tts_timeout_ms"
    case tUttMaxSec = "t_utt_max_sec"
    case tSilMaxMs = "t_sil_max_ms"
    case targetLoudnessLufs = "target_loudness_lufs"
    case maxTruePeakDbtp = "max_true_peak_dbtp"
    case pauseTurnMs = "pause_turn_ms"
    case pauseTopicMs = "pause_topic_ms"
    case pauseNarrativeMs = "pause_narrative_ms"
  }
}

private struct ContractClientLimitParams: Decodable {
  let audioLruMaxBytes: Int64
  let unbookmarkedRetentionDays: Int
  let audioPreloadBufferSec: Double
  let prevGuardSec: Double
  let rewindStepSec: Double
  let lowWaterBufferSec: Double?
  let pauseAbortTimeoutSec: Double?

  enum CodingKeys: String, CodingKey {
    case audioLruMaxBytes = "audio_lru_max_bytes"
    case unbookmarkedRetentionDays = "unbookmarked_retention_days"
    case audioPreloadBufferSec = "audio_preload_buffer_sec"
    case prevGuardSec = "prev_guard_sec"
    case rewindStepSec = "rewind_step_sec"
    case lowWaterBufferSec = "low_water_buffer_sec"
    case pauseAbortTimeoutSec = "pause_abort_timeout_sec"
  }
}

private struct ContractRuntimeParamsDocument: Decodable {
  let selection: ContractSelectionParams
  let synthesis: ContractSynthesisParams
  let clientLimits: ContractClientLimitParams

  enum CodingKeys: String, CodingKey {
    case selection
    case synthesis
    case clientLimits = "client_limits"
  }
}
