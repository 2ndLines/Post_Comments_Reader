import Foundation
import SharedKit

public struct ComplianceFlags: Codable, Sendable, Equatable {
  public let aiGeneratedDisclosure: Bool
  public let deepSynthesisWatermark: Bool

  enum CodingKeys: String, CodingKey {
    case aiGeneratedDisclosure = "ai_generated_disclosure"
    case deepSynthesisWatermark = "deep_synthesis_watermark"
  }
}

public struct SessionMetaEvent: Codable, Sendable, Equatable {
  public let ephemeralTaskId: String
  public let detectedSourceLang: String
  public let effectiveTargetLang: TargetLanguageCode
  public let needTranslation: Bool
  public let effectiveCacheDomain: CacheDomain
  public let complianceFlags: ComplianceFlags
  public let overrideRejectedReason: String?

  enum CodingKeys: String, CodingKey {
    case ephemeralTaskId = "ephemeral_task_id"
    case detectedSourceLang = "detected_source_lang"
    case effectiveTargetLang = "effective_target_lang"
    case needTranslation = "need_translation"
    case effectiveCacheDomain = "effective_cache_domain"
    case complianceFlags = "compliance_flags"
    case overrideRejectedReason = "override_rejected_reason"
  }
}

public enum VideoChapterDirective: String, Codable, Sendable, Equatable {
  case none = "NONE"
  case skipBgm = "SKIP_BGM"
  case playNativeTrack = "PLAY_NATIVE_TRACK"
  case localAsrTranslate = "LOCAL_ASR_TRANSLATE"
}

public struct VideoChapterDirectiveEvent: Codable, Sendable, Equatable {
  public let chapterId: String
  public let directive: VideoChapterDirective
  public let fallbackNotice: String?

  enum CodingKeys: String, CodingKey {
    case chapterId = "chapter_id"
    case directive
    case fallbackNotice = "fallback_notice"
  }
}

public enum ChapterEarconCue: String, Codable, Sendable, Equatable {
  case topicSwitch = "TOPIC_SWITCH"
  case mainPostOpen = "MAIN_POST_OPEN"
  case depthShift = "DEPTH_SHIFT"
  case offlineFallback = "OFFLINE_FALLBACK"
  case tuningWait = "TUNING_WAIT"
  case bookmarkConfirm = "BOOKMARK_CONFIRM"
  case fallbackAlert = "FALLBACK_ALERT"

  public var localEarcon: EarconCue {
    switch self {
    case .tuningWait: return .tuningWait
    case .bookmarkConfirm: return .bookmarkConfirm
    case .offlineFallback, .fallbackAlert: return .fallbackAlert
    case .topicSwitch, .mainPostOpen, .depthShift: return .topicSwitch
    }
  }
}

public struct ChapterOpenEvent: Codable, Sendable, Equatable {
  public let chapterId: String
  public let chapterIndex: Int
  public let title: String
  public let earconCue: ChapterEarconCue

  enum CodingKeys: String, CodingKey {
    case chapterId = "chapter_id"
    case chapterIndex = "chapter_index"
    case title
    case earconCue = "earcon_cue"
  }
}

public enum UtteranceKind: String, Codable, Sendable, Equatable {
  case hostTransition = "HOST_TRANSITION"
  case sameLangVerbatim = "SAME_LANG_VERBATIM"
  case crossLangTranslated = "CROSS_LANG_TRANSLATED"
  case mediaNotice = "MEDIA_NOTICE"
}

public enum UtterancePayload: Sendable, Equatable {
  case hostTransition(hostText: String)
  case sameLangVerbatim(unitId: String, textSha256: String)
  case crossLangTranslated(unitId: String, sourceTextSha256: String, translatedTtsText: String)
  case mediaNotice(unitId: String, noticeText: String)
}

public struct UtteranceReadyEvent: Sendable, Equatable {
  public let utteranceSeq: Int
  public let utteranceId: String
  public let chapterId: String
  public let voiceSlot: String
  public let emotion: EmotionTag
  public let pauseBeforeMs: Int
  public let audioDescriptor: AudioDescriptor
  public let payload: UtterancePayload

  public var utteranceKind: UtteranceKind {
    switch payload {
    case .hostTransition: return .hostTransition
    case .sameLangVerbatim: return .sameLangVerbatim
    case .crossLangTranslated: return .crossLangTranslated
    case .mediaNotice: return .mediaNotice
    }
  }

  public var unitId: String? {
    switch payload {
    case .hostTransition: return nil
    case .sameLangVerbatim(let id, _),
      .crossLangTranslated(let id, _, _),
      .mediaNotice(let id, _):
      return id
    }
  }

  public var expectedTextSha256: String? {
    switch payload {
    case .sameLangVerbatim(_, let sha), .crossLangTranslated(_, let sha, _):
      return sha
    case .hostTransition, .mediaNotice:
      return nil
    }
  }

  public var translatedTtsText: String? {
    if case .crossLangTranslated(_, _, let text) = payload {
      return text
    }
    return nil
  }
}

public struct MeteringCheckpointEvent: Codable, Sendable, Equatable {
  public let billedStandardDurationMs: Int
  public let remainingQuotaMs: Int

  enum CodingKeys: String, CodingKey {
    case billedStandardDurationMs = "billed_standard_duration_ms"
    case remainingQuotaMs = "remaining_quota_ms"
  }
}

public struct HandoverUnit: Codable, Sendable, Equatable {
  public let unitId: String
  public let utteranceKind: UtteranceKind
  public let textSha256: String
  public let translatedTtsText: String?

  enum CodingKeys: String, CodingKey {
    case unitId = "unit_id"
    case utteranceKind = "utterance_kind"
    case textSha256 = "text_sha256"
    case translatedTtsText = "translated_tts_text"
  }
}

public struct QuotaExhaustedHandoverEvent: Codable, Sendable, Equatable {
  public let completedUtteranceSeq: Int
  public let remainingQuotaMs: Int
  public let handoverUnits: [HandoverUnit]

  enum CodingKeys: String, CodingKey {
    case completedUtteranceSeq = "completed_utterance_seq"
    case remainingQuotaMs = "remaining_quota_ms"
    case handoverUnits = "handover_units"
  }
}

public enum SseStreamEvent: Sendable, Equatable {
  case sessionMeta(SessionMetaEvent)
  case videoChapterDirective(VideoChapterDirectiveEvent)
  case chapterOpen(ChapterOpenEvent)
  case utteranceReady(UtteranceReadyEvent)
  case meteringCheckpoint(MeteringCheckpointEvent)
  case quotaExhaustedHandover(QuotaExhaustedHandoverEvent)
}

public struct TranscriptCardEntry: Sendable, Equatable {
  public let utteranceSeq: Int
  public let utteranceId: String
  public let chapterId: String
  public let unitId: String?
  public let utteranceKind: UtteranceKind
  public let originalText: String?
  public let translatedText: String?
  public let hostOrNoticeText: String?
}
