import Foundation
import SharedKit

struct StreamRequestParameters: Sendable {
  let post: CanonicalPost
  let languagePrefs: LanguagePreferences
  let directorPrefs: DirectorPreferences
  let tokenRegion: RegionCode?
  var startUnitId: String?
  /// Moves the current session (resume cursor plus start unit) instead of starting a new one.
  var continuesSession = false
}

private struct TranscriptCardFields {
  let originalText: String?
  let translatedText: String?
  let hostOrNoticeText: String?
}

enum TranscriptCardBuilder {
  static func build(
    utterance: UtteranceReadyEvent,
    postId: String,
    postStore: any EncryptedPostStoring
  ) async throws -> TranscriptCardEntry {
    let localPost = try await postStore.loadPost(postId: postId)
    let localClean = utterance.unitId.flatMap { uid in
      localPost?.units.first(where: { $0.unitId == uid })?.cleanText
    }
    let fields = extractCardFields(payload: utterance.payload, localClean: localClean)
    return TranscriptCardEntry(
      utteranceSeq: utterance.utteranceSeq,
      utteranceId: utterance.utteranceId,
      chapterId: utterance.chapterId,
      unitId: utterance.unitId,
      utteranceKind: utterance.utteranceKind,
      originalText: fields.originalText,
      translatedText: fields.translatedText,
      hostOrNoticeText: fields.hostOrNoticeText
    )
  }

  private static func extractCardFields(payload: UtterancePayload, localClean: String?)
    -> TranscriptCardFields
  {
    switch payload {
    case .sameLangVerbatim:
      return TranscriptCardFields(
        originalText: localClean, translatedText: nil, hostOrNoticeText: nil)
    case .crossLangTranslated(_, _, let translated):
      return TranscriptCardFields(
        originalText: localClean, translatedText: translated, hostOrNoticeText: nil)
    case .hostTransition(let hostText):
      return TranscriptCardFields(
        originalText: nil, translatedText: nil, hostOrNoticeText: hostText)
    case .mediaNotice(_, let noticeText):
      return TranscriptCardFields(
        originalText: localClean, translatedText: nil, hostOrNoticeText: noticeText)
    }
  }
}
