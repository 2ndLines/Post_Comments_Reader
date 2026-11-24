import Foundation
import SharedKit

/// Production `QuotaGateServicing` and `QuotaReserving` backed by `/v2/account/me` and local cache state.
actor BffQuotaGateService: QuotaGateServicing, QuotaReserving {
  private static let lowQuotaThresholdMs = 300_000

  private let config: BffRuntimeConfig
  private let transport: any StreamingHttpTransport
  private let sessionStore: BffSessionStore
  private let playbackController: any PlaybackControlling
  private let postStore: any EncryptedPostStoring
  private let audioCache: EncryptedAudioCacheStore?
  private let languagePrefsProvider: @Sendable () async -> LanguagePreferences
  private let notices: AppNoticeStore
  private let decoder = JSONDecoder()

  private var cachedRemainingQuotaMs: Int?
  private var cachedTier: SubscriptionTier = .free

  init(
    config: BffRuntimeConfig,
    transport: any StreamingHttpTransport,
    sessionStore: BffSessionStore,
    playbackController: any PlaybackControlling,
    postStore: any EncryptedPostStoring,
    audioCache: EncryptedAudioCacheStore? = nil,
    languagePrefsProvider: @escaping @Sendable () async -> LanguagePreferences = {
      LanguagePreferences()
    },
    notices: AppNoticeStore
  ) {
    self.config = config
    self.transport = transport
    self.sessionStore = sessionStore
    self.playbackController = playbackController
    self.postStore = postStore
    self.audioCache = audioCache
    self.languagePrefsProvider = languagePrefsProvider
    self.notices = notices
  }

  func status(forPostId postId: String) async -> QuotaStatus {
    let snapshot = await refreshAccountSnapshot()
    let hasCachedAudio = await audioCache?.hasCompletedSegments(forPostId: postId) ?? false
    let localAvailable = await evaluateLocalReadingAvailability(forPostId: postId)
    if snapshot.remainingQuotaMs == 0 {
      await notices.record(kind: .quotaExhausted, relatedDomain: nil)
    } else if snapshot.remainingQuotaMs <= Self.lowQuotaThresholdMs {
      await notices.record(kind: .quotaLow, relatedDomain: nil)
    }
    return QuotaStatus(
      remainingQuotaMs: snapshot.remainingQuotaMs,
      tier: snapshot.tier,
      isCachedSameVersion: hasCachedAudio,
      isLocalReadingAvailable: localAvailable
    )
  }

  func reserveQuota(forPostId postId: String) async {
    _ = await refreshAccountSnapshot()
  }

  func startLocalReading(postId: String) async {
    try? await playbackController.startOfflineReading(postId: postId)
  }

  func upgrade(to tier: SubscriptionTier) async -> Bool {
    false
  }

  private func evaluateLocalReadingAvailability(forPostId postId: String) async -> Bool {
    guard let post = try? await postStore.loadPost(postId: postId) else {
      return false
    }
    guard let sourceLang = post.detectedSourceLang?.trimmingCharacters(in: .whitespacesAndNewlines),
      !sourceLang.isEmpty
    else {
      return false
    }
    let prefs = await languagePrefsProvider()
    if sourceLang == prefs.targetLang.rawValue { return true }
    return prefs.passthroughLangs.map(\.rawValue).contains(sourceLang)
  }

  private func refreshAccountSnapshot() async -> (remainingQuotaMs: Int, tier: SubscriptionTier) {
    let token = await sessionStore.currentAccessToken()
    let region = await sessionStore.currentRegion()
    guard !token.isEmpty else {
      return (cachedRemainingQuotaMs ?? Int.max, cachedTier)
    }
    let url = config.makeRouter(for: region).baseURL().appendingPathComponent("v2/account/me")
    let headers = [
      "Authorization": "Bearer \(token)",
      "Accept": "application/json",
      "X-Region-Code": region.rawValue,
    ]
    if let (status, data) = try? await transport.fetchData(
      url: url, method: "GET", headers: headers, body: nil),
      status == 200,
      let decoded = try? decoder.decode(BffAccountMeWire.self, from: data)
    {
      cachedRemainingQuotaMs = max(0, decoded.account.remainingQuotaMs)
      cachedTier = decoded.account.tier
      await sessionStore.updateTier(decoded.account.tier)
      return (max(0, decoded.account.remainingQuotaMs), decoded.account.tier)
    }
    return (cachedRemainingQuotaMs ?? Int.max, cachedTier)
  }
}
