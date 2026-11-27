import Foundation
import SharedKit

/// 服务端在首个切片前下发的会话开启事件（与 `SessionOpenedEventSchema` 对齐）。
public struct SessionOpenedEvent: Sendable, Equatable, Decodable {
  public let ephemeralTaskId: String
  public let controllerEpoch: Int
  public let demandRevision: Int
  public let supportCode: String
  public let regionCode: RegionCode
  public let detectedSourceLang: String
  public let effectiveTargetLang: TargetLanguageCode
  public let needTranslation: Bool
  public let effectiveCacheDomain: CacheDomain

  enum CodingKeys: String, CodingKey {
    case ephemeralTaskId = "ephemeral_task_id"
    case controllerEpoch = "controller_epoch"
    case demandRevision = "demand_revision"
    case supportCode = "support_code"
    case regionCode = "region_code"
    case detectedSourceLang = "detected_source_lang"
    case effectiveTargetLang = "effective_target_lang"
    case needTranslation = "need_translation"
    case effectiveCacheDomain = "effective_cache_domain"
  }
}

/// 服务端在全部切片发射完毕后下发的终态完成事件（与 `StreamCompleteEventSchema` 对齐）。
public struct StreamCompleteEvent: Sendable, Equatable, Decodable {
  public let ephemeralTaskId: String
  public let controllerEpoch: Int
  public let demandRevision: Int
  public let resumeCursor: ResumeCursorWire
  public let supportCode: String
  public let emittedUtteranceCount: Int

  enum CodingKeys: String, CodingKey {
    case ephemeralTaskId = "ephemeral_task_id"
    case controllerEpoch = "controller_epoch"
    case demandRevision = "demand_revision"
    case resumeCursor = "resume_cursor"
    case supportCode = "support_code"
    case emittedUtteranceCount = "emitted_utterance_count"
  }
}

/// 服务端在编排或计费终止时下发的结构化错误事件（与 `StreamErrorEventSchema` 对齐）。
public struct StreamErrorEvent: Sendable, Equatable, Decodable {
  public let errorCode: String
  public let message: String
  public let supportCode: String
  public let controllerEpoch: Int
  public let demandRevision: Int

  enum CodingKeys: String, CodingKey {
    case errorCode = "error_code"
    case message
    case supportCode = "support_code"
    case controllerEpoch = "controller_epoch"
    case demandRevision = "demand_revision"
  }
}

/// Extracted task/epoch/revision metadata used to synchronize client resume state.
struct SseCursorSyncMetadata: Sendable, Equatable {
  let taskId: String?
  let epoch: Int
  let revision: Int
}

extension SseStreamEvent {
  var cursorSyncMetadata: SseCursorSyncMetadata? {
    lifecycleCursorSyncMetadata ?? controlCursorSyncMetadata
  }

  private var lifecycleCursorSyncMetadata: SseCursorSyncMetadata? {
    switch self {
    case .sessionOpened(let opened):
      return SseCursorSyncMetadata(
        taskId: opened.ephemeralTaskId,
        epoch: opened.controllerEpoch,
        revision: opened.demandRevision
      )
    case .sessionMeta(let meta):
      return SseCursorSyncMetadata(
        taskId: meta.ephemeralTaskId,
        epoch: meta.controllerEpoch,
        revision: meta.demandRevision
      )
    case .streamComplete(let complete):
      return SseCursorSyncMetadata(
        taskId: complete.ephemeralTaskId,
        epoch: complete.controllerEpoch,
        revision: complete.demandRevision
      )
    case .streamError(let err):
      return SseCursorSyncMetadata(
        taskId: nil,
        epoch: err.controllerEpoch,
        revision: err.demandRevision
      )
    default:
      return nil
    }
  }

  private var controlCursorSyncMetadata: SseCursorSyncMetadata? {
    switch self {
    case .meteringCheckpoint(let ckpt):
      return SseCursorSyncMetadata(
        taskId: nil,
        epoch: ckpt.controllerEpoch,
        revision: ckpt.demandRevision
      )
    case .quotaExhaustedHandover(let handover):
      return SseCursorSyncMetadata(
        taskId: nil,
        epoch: handover.controllerEpoch,
        revision: handover.demandRevision
      )
    default:
      return nil
    }
  }
}
