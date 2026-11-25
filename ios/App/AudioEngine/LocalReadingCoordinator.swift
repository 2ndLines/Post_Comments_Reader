import Foundation
import SharedKit

/// One line of local reading: what to say, in which language, and (when the source is foreign)
/// the language to translate it from on the device first.
public struct LocalSpeechLine: Sendable, Equatable {
  public let text: String
  public let languageCode: String
  public let unitId: String?
  /// Set when `text` is still in this source language and must be translated to `languageCode`.
  public let translateFromLang: String?

  public init(text: String, languageCode: String, unitId: String?, translateFromLang: String? = nil)
  {
    self.text = text
    self.languageCode = languageCode
    self.unitId = unitId
    self.translateFromLang = translateFromLang
  }
}

/// What a local queue reading will read: the first post that can be read on the device, the posts
/// skipped on the way (with a spoken notice each), and the lines in order.
public struct LocalReadingPlan: Sendable, Equatable {
  public let activePostId: String?
  public let reason: OfflineFallbackReason
  public let skippedPostIds: [String]
  public let lines: [LocalSpeechLine]
}

/// Local route of the reading pipeline (SDD v2.6 Section 8 & 9.1): used when the cloud has no quota
/// left or cannot be reached. The pipeline shape is the cloud's (source text, then translation,
/// then speech synthesis) with on-device executors. The cloud-only second-pass cleaning and
/// compliance review have no local counterpart, so local reading uses the client's deterministic
/// `clean_text` (or verified handover text).
///
/// This actor only decides what to read and turns a line into PCM. Playback is the engine's: lines
/// are queued on the same speech track as cloud audio.
public actor LocalReadingCoordinator {
  private static let imageOnlyNoticeText = "该条内容包含图片，可在原文视图查阅。"
  private static let skipForeignNoticeText = "当前帖为未译外语内容且本地翻译不可用，已自动跳过。"

  private let postStore: any EncryptedPostStoring
  private let integrityGate: IntegrityAssertionGate
  private let speechSynthesizer: any LocalSpeechSynthesizing
  private let textTranslator: any LocalTextTranslating
  let config: AudioRuntimeConfig

  public init(
    postStore: any EncryptedPostStoring,
    integrityGate: IntegrityAssertionGate,
    speechSynthesizer: any LocalSpeechSynthesizing,
    textTranslator: any LocalTextTranslating = SystemUnavailableLocalTranslator(),
    config: AudioRuntimeConfig = AudioRuntimeConfig()
  ) {
    self.postStore = postStore
    self.integrityGate = integrityGate
    self.speechSynthesizer = speechSynthesizer
    self.textTranslator = textTranslator
    self.config = config
  }

  /// Cuts the synthesis in progress (a new session started).
  public func cancel() async {
    await speechSynthesizer.cancelSynthesis()
  }

  /// Translation (when needed), then synthesis at the natural rate.
  public func synthesize(_ line: LocalSpeechLine) async throws -> PcmAudioBuffer {
    var text = line.text
    if let sourceLang = line.translateFromLang {
      text = try await textTranslator.translate(
        text: line.text, from: sourceLang, to: line.languageCode)
    }
    return try await speechSynthesizer.synthesize(text: text, languageCode: line.languageCode)
  }

  /// The rest of a post after the cloud quota ran out mid-post. Every unit's text hash is checked
  /// before anything is read.
  public func planQuotaHandover(
    postId: String, handoverUnits: [HandoverUnit], targetLanguage: TargetLanguageCode
  ) async throws -> [LocalSpeechLine] {
    var lines: [LocalSpeechLine] = []
    for unit in handoverUnits {
      let text = try await integrityGate.verifyHandoverUnit(postId: postId, handoverUnit: unit)
      lines.append(
        LocalSpeechLine(text: text, languageCode: targetLanguage.rawValue, unitId: unit.unitId))
    }
    return lines
  }

  /// Picks the first post in the queue that can be read locally. Posts that cannot (missing, no
  /// detected language, foreign without a language pack) are skipped with a spoken notice.
  public func planQueueReading(
    startingPostId: String,
    candidatePostIds: [String],
    languagePrefs: LanguagePreferences,
    reason: OfflineFallbackReason
  ) async throws -> LocalReadingPlan {
    let queue = [startingPostId] + candidatePostIds.filter { $0 != startingPostId }
    var skipped: [String] = []
    var lines: [LocalSpeechLine] = []
    for postId in queue {
      guard let post = try await postStore.loadPost(postId: postId) else {
        skipped.append(postId)
        continue
      }
      if let postLines = await linesIfReadable(post, languagePrefs: languagePrefs) {
        return LocalReadingPlan(
          activePostId: post.postId, reason: reason, skippedPostIds: skipped,
          lines: lines + postLines)
      }
      lines.append(skipNotice(languagePrefs))
      skipped.append(post.postId)
    }
    return LocalReadingPlan(
      activePostId: nil, reason: reason, skippedPostIds: skipped, lines: lines)
  }

  private func linesIfReadable(_ post: CanonicalPost, languagePrefs: LanguagePreferences) async
    -> [LocalSpeechLine]?
  {
    let targetLang = languagePrefs.targetLang.rawValue
    guard
      let sourceLang = post.detectedSourceLang?.trimmingCharacters(in: .whitespacesAndNewlines),
      !sourceLang.isEmpty
    else { return nil }
    let verbatimLanguages = Set(
      ([languagePrefs.targetLang] + languagePrefs.passthroughLangs).map {
        Self.spokenLanguage(of: $0.rawValue)
      })
    let units = selectOfflineUnits(for: post)
    if verbatimLanguages.contains(Self.spokenLanguage(of: sourceLang)) {
      return units.map { unit in
        LocalSpeechLine(
          text: Self.spokenText(of: unit), languageCode: sourceLang, unitId: unit.unitId)
      }
    }
    guard await textTranslator.isLanguagePackAvailable(from: sourceLang, to: targetLang) else {
      return nil
    }
    return units.map { unit in
      let isImageOnly = unit.mediaOnlyType == .image && unit.cleanText.isEmpty
      return LocalSpeechLine(
        text: Self.spokenText(of: unit), languageCode: targetLang, unitId: unit.unitId,
        translateFromLang: isImageOnly ? nil : sourceLang)
    }
  }

  private func skipNotice(_ languagePrefs: LanguagePreferences) -> LocalSpeechLine {
    LocalSpeechLine(
      text: Self.skipForeignNoticeText, languageCode: languagePrefs.targetLang.rawValue,
      unitId: nil)
  }

  /// Language plus script, ignoring region, so a post detected as "en-GB" is read verbatim when
  /// "en-US" is a passthrough language, while "zh-TW" (Hant) and "zh-CN" (Hans) stay apart. Same
  /// rule as the 本地朗读语言包 settings list. The script comes from the maximized identifier, so a
  /// bare code ("en") or a bare region ("zh-TW") resolves too.
  static func spokenLanguage(of code: String) -> String {
    let language = Locale.Language(identifier: Locale.Language(identifier: code).maximalIdentifier)
    let base = language.languageCode?.identifier ?? code.lowercased()
    return [base, language.script?.identifier].compactMap { $0 }.joined(separator: "-")
  }

  private static func spokenText(of unit: CanonicalUnit) -> String {
    unit.mediaOnlyType == .image && unit.cleanText.isEmpty ? imageOnlyNoticeText : unit.cleanText
  }
}
