import Foundation
import SharedKit

/// Incremental chunk-safe Server-Sent Events parser for /v2/streams/orchestrate.
public struct SseFrameParser: Sendable {
  private var buffer = Data()
  private let decoder = JSONDecoder()

  public init() {}

  public mutating func feed(_ chunk: Data) throws -> [SseStreamEvent] {
    buffer.append(chunk)
    var events: [SseStreamEvent] = []

    while let boundary = findEventBoundary() {
      let frameData = buffer.subdata(in: 0..<boundary.range.lowerBound)
      buffer.removeSubrange(0..<boundary.range.upperBound)
      if let event = try parseFrame(frameData) {
        events.append(event)
      }
    }
    return events
  }

  public mutating func flushTrailing() throws -> [SseStreamEvent] {
    guard !buffer.isEmpty else { return [] }
    let remaining = buffer
    buffer.removeAll()
    if let event = try parseFrame(remaining) {
      return [event]
    }
    return []
  }

  private func findEventBoundary() -> (range: Range<Int>, length: Int)? {
    let lfLf = Data([0x0A, 0x0A])
    let crlfCrlf = Data([0x0D, 0x0A, 0x0D, 0x0A])
    let lfRange = buffer.range(of: lfLf)
    let crlfRange = buffer.range(of: crlfCrlf)
    switch (lfRange, crlfRange) {
    case (.some(let firstRange), .some(let secondRange)):
      return firstRange.lowerBound <= secondRange.lowerBound
        ? (firstRange, 2) : (secondRange, 4)
    case (.some(let firstRange), .none):
      return (firstRange, 2)
    case (.none, .some(let secondRange)):
      return (secondRange, 4)
    case (.none, .none):
      return nil
    }
  }

  private func parseFrame(_ rawData: Data) throws -> SseStreamEvent? {
    guard let text = String(data: rawData, encoding: .utf8) else {
      throw AudioEngineError.invalidServerResponse(reason: "Invalid UTF-8 SSE frame")
    }
    var dataLines: [String] = []
    for rawLine in text.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline) {
      let line = String(rawLine)
      if line.hasPrefix(":") || line.isEmpty {
        continue
      }
      if line.hasPrefix("data:") {
        let stripped = line.dropFirst(5)
        let trimmed = stripped.hasPrefix(" ") ? String(stripped.dropFirst()) : String(stripped)
        dataLines.append(trimmed)
      }
    }
    guard !dataLines.isEmpty else { return nil }
    let payloadText = dataLines.joined(separator: "\n")
    if payloadText == "[DONE]" { return nil }
    return try decodeEventJson(Data(payloadText.utf8))
  }

  private func decodeEventJson(_ jsonData: Data) throws -> SseStreamEvent {
    let probe = try decoder.decode(EventNameProbe.self, from: jsonData)
    switch probe.event {
    case "session_meta":
      return .sessionMeta(try decoder.decode(SessionMetaEvent.self, from: jsonData))
    case "video_chapter_directive":
      return .videoChapterDirective(
        try decoder.decode(VideoChapterDirectiveEvent.self, from: jsonData))
    case "chapter_open":
      return .chapterOpen(try decoder.decode(ChapterOpenEvent.self, from: jsonData))
    case "utterance_ready":
      return .utteranceReady(try decodeUtterance(jsonData))
    case "metering_checkpoint":
      return .meteringCheckpoint(try decoder.decode(MeteringCheckpointEvent.self, from: jsonData))
    case "quota_exhausted_handover":
      return .quotaExhaustedHandover(
        try decoder.decode(QuotaExhaustedHandoverEvent.self, from: jsonData))
    default:
      throw AudioEngineError.invalidServerResponse(reason: "Unknown SSE event \(probe.event)")
    }
  }

  private func decodeUtterance(_ jsonData: Data) throws -> UtteranceReadyEvent {
    let raw = try decoder.decode(RawUtteranceWire.self, from: jsonData)
    let payload: UtterancePayload
    switch raw.utteranceKind {
    case .hostTransition:
      guard let hostText = raw.hostText else {
        throw AudioEngineError.invalidServerResponse(reason: "Missing host_text")
      }
      payload = .hostTransition(hostText: hostText)
    case .sameLangVerbatim:
      guard let unitId = raw.unitId, let textSha = raw.textSha256 else {
        throw AudioEngineError.invalidServerResponse(reason: "Missing unit_id or text_sha256")
      }
      payload = .sameLangVerbatim(unitId: unitId, textSha256: textSha)
    case .crossLangTranslated:
      guard let unitId = raw.unitId, let srcSha = raw.sourceTextSha256,
        let translated = raw.translatedTtsText
      else {
        throw AudioEngineError.invalidServerResponse(reason: "Missing cross-lang fields")
      }
      payload = .crossLangTranslated(
        unitId: unitId, sourceTextSha256: srcSha, translatedTtsText: translated)
    case .mediaNotice:
      guard let unitId = raw.unitId, let notice = raw.noticeText else {
        throw AudioEngineError.invalidServerResponse(reason: "Missing media notice fields")
      }
      payload = .mediaNotice(unitId: unitId, noticeText: notice)
    }

    return UtteranceReadyEvent(
      utteranceSeq: raw.utteranceSeq,
      utteranceId: raw.utteranceId,
      chapterId: raw.chapterId,
      voiceSlot: raw.voiceSlot,
      emotion: raw.emotion,
      pauseBeforeMs: raw.pauseBeforeMs,
      audioDescriptor: raw.audioDescriptor,
      payload: payload
    )
  }
}

private struct EventNameProbe: Decodable {
  let event: String
}

private struct RawUtteranceWire: Decodable {
  let utteranceSeq: Int
  let utteranceId: String
  let chapterId: String
  let utteranceKind: UtteranceKind
  let unitId: String?
  let textSha256: String?
  let sourceTextSha256: String?
  let translatedTtsText: String?
  let hostText: String?
  let noticeText: String?
  let voiceSlot: String
  let emotion: EmotionTag
  let pauseBeforeMs: Int
  let audioDescriptor: AudioDescriptor

  enum CodingKeys: String, CodingKey {
    case utteranceSeq = "utterance_seq"
    case utteranceId = "utterance_id"
    case chapterId = "chapter_id"
    case utteranceKind = "utterance_kind"
    case unitId = "unit_id"
    case textSha256 = "text_sha256"
    case sourceTextSha256 = "source_text_sha256"
    case translatedTtsText = "translated_tts_text"
    case hostText = "host_text"
    case noticeText = "notice_text"
    case voiceSlot = "voice_slot"
    case emotion
    case pauseBeforeMs = "pause_before_ms"
    case audioDescriptor = "audio_descriptor"
  }
}
