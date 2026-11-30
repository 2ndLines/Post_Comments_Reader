import ConvergedAPI
import Foundation
import SharedKit

/// Production `QuotaGateServicing` and `QuotaReserving` backed by `ConvergedApiRoute.accountMe` and local cache state.
actor BffQuotaGateService: QuotaGateServicing, QuotaReserving {
  private static let lowQuotaRatioPercent = 10

  private let config: BffRuntimeConfig
  private let transport: any StreamingHttpTransport
  private let sessionStore: BffSessionStore
  private let playbackController: any PlaybackControlling
  private let postStore: any EncryptedPostStoring
  private let audioCache: EncryptedAudioCacheStore?
  private let languagePrefsProvider: @Sendable () async -> LanguagePreferences
  private let notices: AppNoticeStore

  private var cachedRemainingMc: Int?
  private var cachedGrantedMc: Int?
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
    if snapshot.remainingMc == 0 {
      await notices.record(kind: .quotaExhausted, relatedDomain: nil)
    } else if Self.isLowQuota(remainingMc: snapshot.remainingMc, grantedMc: snapshot.grantedMc) {
      await notices.record(kind: .quotaLow, relatedDomain: nil)
    }
    return QuotaStatus(
      remainingMc: snapshot.remainingMc,
      grantedMc: snapshot.grantedMc,
      tier: snapshot.tier,
      isCachedSameVersion: hasCachedAudio,
      isLocalReadingAvailable: localAvailable
    )
  }

  private static func isLowQuota(remainingMc: Int, grantedMc: Int) -> Bool {
    guard remainingMc > 0, grantedMc > 0 else { return false }
    let lhs = remainingMc.multipliedReportingOverflow(by: 100)
    let rhs = grantedMc.multipliedReportingOverflow(by: Self.lowQuotaRatioPercent)
    if !lhs.overflow, !rhs.overflow {
      return lhs.partialValue <= rhs.partialValue
    }
    return Double(remainingMc) * 100.0 <= Double(grantedMc) * Double(Self.lowQuotaRatioPercent)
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

  private struct AccountQuotaSnapshot: Sendable {
    let remainingMc: Int
    let grantedMc: Int
    let tier: SubscriptionTier
  }

  private func refreshAccountSnapshot() async -> AccountQuotaSnapshot {
    guard
      let client = await makeConvergedAPIClient(
        config: config, transport: transport, sessionStore: sessionStore)
    else {
      return AccountQuotaSnapshot(
        remainingMc: cachedRemainingMc ?? Int.max,
        grantedMc: cachedGrantedMc ?? Int.max,
        tier: cachedTier)
    }
    if case .ok(let success) = try? await client.accountMe(), let decoded = try? success.body.json {
      let remainingMc = max(0, decoded.account.remainingMc)
      let grantedMc = max(0, decoded.account.grantedMc)
      let tier = decoded.account.domainTier
      cachedRemainingMc = remainingMc
      cachedGrantedMc = grantedMc
      cachedTier = tier
      await sessionStore.updateTier(tier)
      return AccountQuotaSnapshot(remainingMc: remainingMc, grantedMc: grantedMc, tier: tier)
    }
    return AccountQuotaSnapshot(
      remainingMc: cachedRemainingMc ?? Int.max,
      grantedMc: cachedGrantedMc ?? Int.max,
      tier: cachedTier)
  }
}
