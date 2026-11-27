import Foundation
import SharedKit

public struct ComplianceFlags: Codable, Sendable, Equatable {
  public let aiGeneratedDisclosure: Bool
  public let deepSynthesisWatermark: Bool

  public init(aiGeneratedDisclosure: Bool, deepSynthesisWatermark: Bool) {
    self.aiGeneratedDisclosure = aiGeneratedDisclosure
    self.deepSynthesisWatermark = deepSynthesisWatermark
  }

  enum CodingKeys: String, CodingKey {
    case aiGeneratedDisclosure = "ai_generated_disclosure"
    case deepSynthesisWatermark = "deep_synthesis_watermark"
  }
}

public struct SessionMetaEvent: Codable, Sendable, Equatable {
  public let ephemeralTaskId: String
  public let controllerEpoch: Int
  public let demandRevision: Int
  public let detectedSourceLang: String
  public let effectiveTargetLang: TargetLanguageCode
  public let needTranslation: Bool
  public let effectiveCacheDomain: CacheDomain
  public let complianceFlags: ComplianceFlags
  public let overrideRejectedReason: String?

  public init(
    ephemeralTaskId: String,
    detectedSourceLang: String,
    effectiveTargetLang: TargetLanguageCode,
    needTranslation: Bool,
    effectiveCacheDomain: CacheDomain,
    complianceFlags: ComplianceFlags,
    overrideRejectedReason: String?,
    controllerEpoch: Int = 1,
    demandRevision: Int = 1
  ) {
    self.ephemeralTaskId = ephemeralTaskId
    self.controllerEpoch = max(1, controllerEpoch)
    self.demandRevision = max(1, demandRevision)
    self.detectedSourceLang = detectedSourceLang
    self.effectiveTargetLang = effectiveTargetLang
    self.needTranslation = needTranslation
    self.effectiveCacheDomain = effectiveCacheDomain
    self.complianceFlags = complianceFlags
    self.overrideRejectedReason = overrideRejectedReason
  }

  enum CodingKeys: String, CodingKey {
    case ephemeralTaskId = "ephemeral_task_id"
    case controllerEpoch = "controller_epoch"
    case demandRevision = "demand_revision"
    case detectedSourceLang = "detected_source_lang"
    case effectiveTargetLang = "effective_target_lang"
    case needTranslation = "need_translation"
    case effectiveCacheDomain = "effective_cache_domain"
    case complianceFlags = "compliance_flags"
    case aiGeneratedDisclosure = "ai_generated_disclosure"
    case deepSynthesisWatermark = "deep_synthesis_watermark"
    case overrideRejectedReason = "override_rejected_reason"
  }

  public init(from decoder: any Decoder) throws {
    let container = try decoder.container(keyedBy: CodingKeys.self)
    let taskId = try container.decode(String.self, forKey: .ephemeralTaskId)
    let epoch = try container.decodeIfPresent(Int.self, forKey: .controllerEpoch) ?? 1
    let revision = try container.decodeIfPresent(Int.self, forKey: .demandRevision) ?? 1
    let srcLang = try container.decode(String.self, forKey: .detectedSourceLang)
    let tgtLang = try container.decode(TargetLanguageCode.self, forKey: .effectiveTargetLang)
    let needsTrans = try container.decode(Bool.self, forKey: .needTranslation)
    let domain = try container.decode(CacheDomain.self, forKey: .effectiveCacheDomain)
    let flags = try Self.decodeComplianceFlags(from: container)
    let rejected = try container.decodeIfPresent(String.self, forKey: .overrideRejectedReason)
    self.init(
      ephemeralTaskId: taskId,
      detectedSourceLang: srcLang,
      effectiveTargetLang: tgtLang,
      needTranslation: needsTrans,
      effectiveCacheDomain: domain,
      complianceFlags: flags,
      overrideRejectedReason: rejected,
      controllerEpoch: epoch,
      demandRevision: revision
    )
  }

  private static func decodeComplianceFlags(from container: KeyedDecodingContainer<CodingKeys>)
    throws -> ComplianceFlags
  {
    if let nested = try container.decodeIfPresent(ComplianceFlags.self, forKey: .complianceFlags) {
      return nested
    }
    let disclosure = try container.decode(Bool.self, forKey: .aiGeneratedDisclosure)
    let watermark = try container.decode(Bool.self, forKey: .deepSynthesisWatermark)
    return ComplianceFlags(
      aiGeneratedDisclosure: disclosure, deepSynthesisWatermark: watermark)
  }

  public func encode(to encoder: any Encoder) throws {
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(ephemeralTaskId, forKey: .ephemeralTaskId)
    try container.encode(controllerEpoch, forKey: .controllerEpoch)
    try container.encode(demandRevision, forKey: .demandRevision)
    try container.encode(detectedSourceLang, forKey: .detectedSourceLang)
    try container.encode(effectiveTargetLang, forKey: .effectiveTargetLang)
    try container.encode(needTranslation, forKey: .needTranslation)
    try container.encode(effectiveCacheDomain, forKey: .effectiveCacheDomain)
    try container.encode(complianceFlags, forKey: .complianceFlags)
    try container.encode(complianceFlags.aiGeneratedDisclosure, forKey: .aiGeneratedDisclosure)
    try container.encode(complianceFlags.deepSynthesisWatermark, forKey: .deepSynthesisWatermark)
    try container.encode(overrideRejectedReason, forKey: .overrideRejectedReason)
  }
}
