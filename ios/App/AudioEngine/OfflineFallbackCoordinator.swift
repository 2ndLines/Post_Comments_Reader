import Foundation
import SharedKit

public struct OfflineFallbackOutcome: Sendable, Equatable {
  public let activePostId: String?
  public let reason: OfflineFallbackReason
  public let skippedPostIds: [String]
  public let spokenUnitsCount: Int
}

/// Handles mid-post quota handover and offline / circuit-breaker local playback (SDD v2.6 Section 8 & 9.1).
public actor OfflineFallbackCoordinator {
  private static let imageOnlyNoticeText = "该条内容包含图片，可在原文视图查阅。"
  private static let skipForeignNoticeText = "当前帖为未译外语内容且离线翻译不可用，已自动跳过。"

  private let postStore: any EncryptedPostStoring
  private let integrityGate: IntegrityAssertionGate
  private let speechSynthesizer: any OfflineSpeechSynthesizing
  private let textTranslator: any OfflineTextTranslating
  private let mixer: AudioMixerPipeline
  private let config: AudioRuntimeConfig

  public init(
    postStore: any EncryptedPostStoring,
    integrityGate: IntegrityAssertionGate,
    speechSynthesizer: any OfflineSpeechSynthesizing,
    textTranslator: any OfflineTextTranslating = SystemUnavailableOfflineTranslator(),
    mixer: AudioMixerPipeline,
    config: AudioRuntimeConfig = AudioRuntimeConfig()
  ) {
    self.postStore = postStore
    self.integrityGate = integrityGate
    self.speechSynthesizer = speechSynthesizer
    self.textTranslator = textTranslator
    self.mixer = mixer
    self.config = config
  }

  public func stopSpeaking() async {
    await speechSynthesizer.stopSpeaking()
  }

  public func executeQuotaExhaustedHandover(
    postId: String,
    handoverUnits: [HandoverUnit],
    targetLanguage: TargetLanguageCode,
    playbackRate: Double
  ) async throws {
    await mixer.playEarcon(.fallbackAlert)
    for unit in handoverUnits {
      let text = try await integrityGate.verifyHandoverUnit(postId: postId, handoverUnit: unit)
      try await speechSynthesizer.speak(
        text: text,
        languageCode: targetLanguage.rawValue,
        rate: playbackRate
      )
    }
  }

  public func executeOfflineQueueFallback(
    startingPostId: String,
    candidatePostIds: [String],
    languagePrefs: LanguagePreferences,
    playbackRate: Double,
    reason: OfflineFallbackReason
  ) async throws -> OfflineFallbackOutcome {
    await mixer.playEarcon(.fallbackAlert)
    let queue = [startingPostId] + candidatePostIds.filter { $0 != startingPostId }
    var skipped: [String] = []

    for postId in queue {
      guard let post = try await postStore.loadPost(postId: postId) else {
        skipped.append(postId)
        continue
      }
      if let spokenCount = try await tryPlayCachedPost(
        post: post,
        languagePrefs: languagePrefs,
        playbackRate: playbackRate
      ) {
        return OfflineFallbackOutcome(
          activePostId: post.postId,
          reason: reason,
          skippedPostIds: skipped,
          spokenUnitsCount: spokenCount
        )
      }
      skipped.append(post.postId)
    }

    return OfflineFallbackOutcome(
      activePostId: nil,
      reason: reason,
      skippedPostIds: skipped,
      spokenUnitsCount: 0
    )
  }

  public func selectOfflineUnits(for post: CanonicalPost) -> [CanonicalUnit] {
    let skipVideoTranscript = post.videoChapter.videoChapterMode == .skipBgm
    let mainUnits = post.units.filter { unit in
      if unit.unitKind == .videoTranscript { return !skipVideoTranscript }
      return unit.unitKind == .postBody
    }
    let rawComments = post.units.filter { $0.unitKind == .comment }
    let hasPositiveUpvotes = rawComments.contains { $0.upvotes > 0 }
    let filtered = rawComments.enumerated().filter { !isLowInfoJunk($0.element) }

    let ordered: [CanonicalUnit]
    if hasPositiveUpvotes {
      ordered =
        filtered
        .sorted { lhs, rhs in
          if lhs.element.upvotes != rhs.element.upvotes {
            return lhs.element.upvotes > rhs.element.upvotes
          }
          return lhs.offset < rhs.offset
        }
        .map(\.element)
    } else {
      ordered = filtered.map(\.element)
    }
    return mainUnits + Array(ordered.prefix(config.nBrief))
  }

  private func tryPlayCachedPost(
    post: CanonicalPost,
    languagePrefs: LanguagePreferences,
    playbackRate: Double
  ) async throws -> Int? {
    let targetLang = languagePrefs.targetLang.rawValue
    guard
      let sourceLang = post.detectedSourceLang?.trimmingCharacters(in: .whitespacesAndNewlines),
      !sourceLang.isEmpty
    else {
      try await speechSynthesizer.speak(
        text: Self.skipForeignNoticeText,
        languageCode: targetLang,
        rate: playbackRate
      )
      return nil
    }

    let passthrough = Set(languagePrefs.passthroughLangs.map(\.rawValue))
    if sourceLang == targetLang || passthrough.contains(sourceLang) {
      return try await speakSameLanguageUnits(
        for: post,
        languageCode: sourceLang,
        playbackRate: playbackRate
      )
    }

    let hasPack = await textTranslator.isLanguagePackAvailable(from: sourceLang, to: targetLang)
    guard hasPack else {
      try await speechSynthesizer.speak(
        text: Self.skipForeignNoticeText,
        languageCode: targetLang,
        rate: playbackRate
      )
      return nil
    }

    return try await speakTranslatedForeignUnits(
      for: post,
      sourceLang: sourceLang,
      targetLang: targetLang,
      playbackRate: playbackRate
    )
  }

  private func speakSameLanguageUnits(
    for post: CanonicalPost,
    languageCode: String,
    playbackRate: Double
  ) async throws -> Int {
    let units = selectOfflineUnits(for: post)
    for unit in units {
      let text =
        unit.mediaOnlyType == .image && unit.cleanText.isEmpty
        ? Self.imageOnlyNoticeText : unit.cleanText
      try await speechSynthesizer.speak(
        text: text, languageCode: languageCode, rate: playbackRate
      )
    }
    return units.count
  }

  private func speakTranslatedForeignUnits(
    for post: CanonicalPost,
    sourceLang: String,
    targetLang: String,
    playbackRate: Double
  ) async throws -> Int {
    let units = selectOfflineUnits(for: post)
    for unit in units {
      if unit.mediaOnlyType == .image && unit.cleanText.isEmpty {
        try await speechSynthesizer.speak(
          text: Self.imageOnlyNoticeText, languageCode: targetLang, rate: playbackRate
        )
      } else {
        let translated = try await textTranslator.translate(
          text: unit.cleanText, from: sourceLang, to: targetLang
        )
        try await speechSynthesizer.speak(
          text: translated, languageCode: targetLang, rate: playbackRate
        )
      }
    }
    return units.count
  }

  private func isLowInfoJunk(_ unit: CanonicalUnit) -> Bool {
    guard unit.mediaOnlyType == .none else { return false }
    let visible = unit.cleanText.filter { !$0.isWhitespace && !$0.isNewline }
    guard visible.count >= config.minOfflineInfoGraphemes else { return true }
    var counts: [Character: Int] = [:]
    for char in visible { counts[char, default: 0] += 1 }
    guard counts.count > 1 else { return true }
    let total = Double(visible.count)
    var entropy = 0.0
    for count in counts.values {
      let probability = Double(count) / total
      entropy -= probability * log(probability)
    }
    let normalizedEntropy = entropy / log(total)
    return normalizedEntropy < 0.15
  }
}
