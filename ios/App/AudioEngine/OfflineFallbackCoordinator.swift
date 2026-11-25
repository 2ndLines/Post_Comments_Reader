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
  let config: AudioRuntimeConfig
  /// Bumped by `stopSpeaking()`; a reading loop that sees a newer value stops at once.
  private var readingGeneration: UInt64 = 0
  private var isPaused = false
  private var pauseWaiters: [CheckedContinuation<Void, Never>] = []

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

  /// Cancels the reading in progress: the current utterance is cut and no further unit is spoken.
  public func stopSpeaking() async {
    readingGeneration &+= 1
    releasePauseWaiters()
    await speechSynthesizer.stopSpeaking()
  }

  /// Holds the reading mid-utterance; the loop waits instead of moving on to the next unit.
  public func pauseSpeaking() async {
    isPaused = true
    await speechSynthesizer.pauseSpeaking()
  }

  public func continueSpeaking() async {
    releasePauseWaiters()
    await speechSynthesizer.continueSpeaking()
  }

  private func releasePauseWaiters() {
    isPaused = false
    let waiters = pauseWaiters
    pauseWaiters.removeAll()
    for waiter in waiters { waiter.resume() }
  }

  /// Speaks one line on behalf of the reading started at `generation`, honouring pause and stop.
  private func speak(_ text: String, languageCode: String, rate: Double, generation: UInt64)
    async throws
  {
    try ensureCurrent(generation)
    while isPaused {
      await withCheckedContinuation { pauseWaiters.append($0) }
      try ensureCurrent(generation)
    }
    try await speechSynthesizer.speak(text: text, languageCode: languageCode, rate: rate)
    try ensureCurrent(generation)
  }

  private func ensureCurrent(_ generation: UInt64) throws {
    if generation != readingGeneration { throw CancellationError() }
  }

  private func beginReading() -> UInt64 {
    readingGeneration &+= 1
    isPaused = false
    return readingGeneration
  }

  public func executeQuotaExhaustedHandover(
    postId: String,
    handoverUnits: [HandoverUnit],
    targetLanguage: TargetLanguageCode,
    playbackRate: Double
  ) async throws {
    let generation = beginReading()
    await mixer.playEarcon(.fallbackAlert)
    for unit in handoverUnits {
      let text = try await integrityGate.verifyHandoverUnit(postId: postId, handoverUnit: unit)
      try await speak(
        text, languageCode: targetLanguage.rawValue, rate: playbackRate, generation: generation)
    }
  }

  public func executeOfflineQueueFallback(
    startingPostId: String,
    candidatePostIds: [String],
    languagePrefs: LanguagePreferences,
    playbackRate: Double,
    reason: OfflineFallbackReason,
    onReadingPost: (@Sendable (String) async -> Void)? = nil
  ) async throws -> OfflineFallbackOutcome {
    let generation = beginReading()
    await mixer.playEarcon(.fallbackAlert)
    let queue = [startingPostId] + candidatePostIds.filter { $0 != startingPostId }
    var skipped: [String] = []

    for postId in queue {
      guard let post = try await postStore.loadPost(postId: postId) else {
        skipped.append(postId)
        continue
      }
      await onReadingPost?(post.postId)
      if let spokenCount = try await tryPlayCachedPost(
        post: post,
        languagePrefs: languagePrefs,
        playbackRate: playbackRate,
        generation: generation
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

  private func tryPlayCachedPost(
    post: CanonicalPost,
    languagePrefs: LanguagePreferences,
    playbackRate: Double,
    generation: UInt64
  ) async throws -> Int? {
    let targetLang = languagePrefs.targetLang.rawValue
    guard
      let sourceLang = post.detectedSourceLang?.trimmingCharacters(in: .whitespacesAndNewlines),
      !sourceLang.isEmpty
    else {
      try await speak(
        Self.skipForeignNoticeText, languageCode: targetLang, rate: playbackRate,
        generation: generation)
      return nil
    }

    let passthrough = Set(languagePrefs.passthroughLangs.map(\.rawValue))
    if sourceLang == targetLang || passthrough.contains(sourceLang) {
      return try await speakSameLanguageUnits(
        for: post,
        languageCode: sourceLang,
        playbackRate: playbackRate,
        generation: generation
      )
    }

    let hasPack = await textTranslator.isLanguagePackAvailable(from: sourceLang, to: targetLang)
    guard hasPack else {
      try await speak(
        Self.skipForeignNoticeText, languageCode: targetLang, rate: playbackRate,
        generation: generation)
      return nil
    }

    return try await speakTranslatedForeignUnits(
      for: post,
      sourceLang: sourceLang,
      targetLang: targetLang,
      playbackRate: playbackRate,
      generation: generation
    )
  }

  private func speakSameLanguageUnits(
    for post: CanonicalPost,
    languageCode: String,
    playbackRate: Double,
    generation: UInt64
  ) async throws -> Int {
    let units = selectOfflineUnits(for: post)
    for unit in units {
      let text =
        unit.mediaOnlyType == .image && unit.cleanText.isEmpty
        ? Self.imageOnlyNoticeText : unit.cleanText
      try await speak(text, languageCode: languageCode, rate: playbackRate, generation: generation)
    }
    return units.count
  }

  private func speakTranslatedForeignUnits(
    for post: CanonicalPost,
    sourceLang: String,
    targetLang: String,
    playbackRate: Double,
    generation: UInt64
  ) async throws -> Int {
    let units = selectOfflineUnits(for: post)
    for unit in units {
      if unit.mediaOnlyType == .image && unit.cleanText.isEmpty {
        try await speak(
          Self.imageOnlyNoticeText, languageCode: targetLang, rate: playbackRate,
          generation: generation)
      } else {
        let translated = try await textTranslator.translate(
          text: unit.cleanText, from: sourceLang, to: targetLang
        )
        try await speak(
          translated, languageCode: targetLang, rate: playbackRate, generation: generation)
      }
    }
    return units.count
  }
}
