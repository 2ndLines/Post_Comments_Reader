import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

@MainActor
struct QuotaGuideAndFilingViewTests {
  @Test func `Quota usage guide catalog items count and content validity`() {
    let items = QuotaUsageGuideCatalog.items()
    #expect(items.count == 4)
    for item in items {
      #expect(!item.id.isEmpty)
      #expect(!item.title.isEmpty)
      #expect(!item.detail.isEmpty)
    }

    let bannedWords = ["点赞数", "收藏数", "浏览量", "热度", "热榜", "排名", "一楼", "二楼", "层主"]
    for item in items {
      for word in bannedWords {
        #expect(!item.title.contains(word))
        #expect(!item.detail.contains(word))
      }
    }
  }

  @Test func `Quota formatting from millicredits`() {
    #expect(QuotaUsageGuideCatalog.formatCreditsFromMc(0) == "0 点")
    #expect(QuotaUsageGuideCatalog.formatCreditsFromMc(-50) == "0 点")
    #expect(QuotaUsageGuideCatalog.formatCreditsFromMc(1_500) == "1.5 点")
    #expect(QuotaUsageGuideCatalog.formatCreditsFromMc(120_000) == "120 点")
  }

  @Test func `Regional filing visibility and items for CN region`() {
    #expect(RegionBundleProfile.shouldShowAlgorithmFiling(for: .cnRegion) == true)
    let filingItems = RegionBundleProfile.cnAlgorithmFilingItems()
    #expect(!filingItems.isEmpty)

    let bannedWords = ["点赞数", "收藏数", "浏览量", "热度", "热榜", "排名", "一楼", "二楼", "层主"]
    for item in filingItems {
      #expect(!item.id.isEmpty)
      #expect(!item.roleTitle.isEmpty)
      #expect(!item.capabilitySummary.isEmpty)
      #expect(!item.synthesisDisclosure.isEmpty)
      for word in bannedWords {
        #expect(!item.roleTitle.contains(word))
        #expect(!item.capabilitySummary.contains(word))
        #expect(!item.synthesisDisclosure.contains(word))
      }
    }
  }

  @Test func `SettingsViewModel supportCode presentation`() {
    let account = SpyAccountForSupportCode()
    let vault = InMemoryKeychainVault()
    let sites = KeychainSiteSessionManager(keychain: vault)
    let model = SettingsViewModel(account: account, siteSessions: sites)

    model.applyRemoteProfile(
      summary: AccountSummary(
        displayName: "CN User",
        homeRegion: .cnRegion,
        tier: .pro,
        signInMethod: .apple,
        accountIdentifier: "cn_user@apple.com",
        remainingMc: 95_000,
        supportCode: "SUP-CN-8899"
      ),
      remainingMc: 95_000,
      targetLanguageCode: "zh-CN",
      passthroughLanguageCodes: nil
    )

    #expect(model.summary?.remainingMc == 95_000)
    #expect(model.summary?.supportCode == "SUP-CN-8899")
  }

  @Test func `QuotaDisplayFormatter clamps percentages and never outputs points or totals`() {
    #expect(QuotaDisplayFormatter.clampedPercentage(-40) == 0)
    #expect(QuotaDisplayFormatter.clampedPercentage(0) == 0)
    #expect(QuotaDisplayFormatter.clampedPercentage(64) == 64)
    #expect(QuotaDisplayFormatter.clampedPercentage(140) == 100)
    #expect(QuotaDisplayFormatter.clampedPercentage(remainingMc: -100, grantedMc: 1000) == 0)
    #expect(QuotaDisplayFormatter.clampedPercentage(remainingMc: 500, grantedMc: 1000) == 50)

    let exhaustedText = QuotaDisplayFormatter.remainingSummaryText(remainingQuotaPct: -10)
    #expect(exhaustedText.contains("0%"))
    #expect(exhaustedText.contains("本期额度已用完"))
    #expect(!exhaustedText.contains("点"))

    let positiveText = QuotaDisplayFormatter.remainingSummaryText(remainingQuotaPct: 72)
    #expect(positiveText.contains("72%"))
    #expect(!positiveText.contains("点"))

    let resetText = QuotaDisplayFormatter.resetDateText(
      resetAtEpochMs: 1_796_083_200_000,
      locale: Locale(identifier: "zh_CN"),
      timeZone: TimeZone(secondsFromGMT: 0) ?? .current
    )
    #expect(resetText != nil)
    #expect(resetText?.contains("2026") == true)

    let priceTitle = QuotaDisplayFormatter.upgradeButtonTitle(
      for: .plus, productPrices: [.plus: "¥28/月"])
    #expect(priceTitle.contains("¥28/月"))
  }

  @Test func `SubscriptionView never references absolute credit formatting`() throws {
    let url = URL(fileURLWithPath: #filePath)
      .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
      .appendingPathComponent("App/Features/Quota/SubscriptionView.swift")
    let source = try String(contentsOf: url, encoding: .utf8)
    #expect(!source.contains("formatCreditsFromMc"))
    #expect(!source.contains("grantedMc"))

    let clampedView = SubscriptionView(currentTier: .plus, remainingQuotaPct: -25)
    #expect(clampedView.remainingQuotaPct == 0)
  }

  @Test func `QuotaReferenceRateDisplay formats server reference consumption rates`() {
    let tts = QuotaReferenceRateDisplay(
      category: "TTS", pointsPerUnit: 1.0, unitKey: "PER_AUDIO_MIN")
    let translation = QuotaReferenceRateDisplay(
      category: "TRANSLATION", pointsPerUnit: 0.4, unitKey: "PER_1K_CHARS")
    let textGen = QuotaReferenceRateDisplay(
      category: "TEXT_GENERATION", pointsPerUnit: 0.2, unitKey: "PER_POST")

    #expect(tts.formattedRate == "约 1.0 点 / 分钟音频")
    #expect(translation.formattedRate == "约 0.4 点 / 千字翻译")
    #expect(textGen.formattedRate == "约 0.2 点 / 篇帖子")
  }

  @Test func `SettingsViewModel emits downgrade notice with tier and remaining percentage`() async {
    let account = SpyAccountForSupportCode()
    let vault = InMemoryKeychainVault()
    let sites = KeychainSiteSessionManager(keychain: vault)
    let model = SettingsViewModel(account: account, siteSessions: sites)
    var downgradeNotices: [String] = []
    model.onSubscriptionDowngradeNotice = { downgradeNotices.append($0) }

    model.applyRemoteProfile(
      summary: AccountSummary(
        displayName: "Listener", homeRegion: .globalRegion, tier: .pro, remainingMc: 120_000),
      remainingMc: 120_000,
      targetLanguageCode: "zh-CN",
      passthroughLanguageCodes: nil,
      remainingQuotaPct: 80,
      quotaResetAtEpochMs: 1_796_083_200_000
    )
    #expect(downgradeNotices.isEmpty)
    #expect(model.remainingQuotaPct == 80)

    model.applyRemoteProfile(
      summary: AccountSummary(
        displayName: "Listener", homeRegion: .globalRegion, tier: .free, remainingMc: 0),
      remainingMc: 0,
      targetLanguageCode: "zh-CN",
      passthroughLanguageCodes: nil,
      remainingQuotaPct: -5,
      quotaResetAtEpochMs: 1_796_083_200_000
    )
    #expect(model.remainingQuotaPct == 0)
    #expect(downgradeNotices.count == 1)
    #expect(downgradeNotices.first?.contains("FREE") == true)
    #expect(downgradeNotices.first?.contains("0%") == true)
  }

  @Test func `BffAccountProfileSync decodes quota pct, reset date, rates, and legacy fallback`()
    async throws
  {
    let baseURL = try #require(URL(string: "http://127.0.0.1:8787"))
    let config = BffRuntimeConfig(
      defaultRegion: .globalRegion, baseURL: baseURL, allowsLocalPlaintextHTTP: true)
    let transport = BillingMockTransport()
    let sessionStore = BffSessionStore(
      keychain: InMemoryKeychainVault(), defaultRegion: .globalRegion)
    try await sessionStore.saveSession(
      StoredBffSession(
        accountId: "acc_bill", displayName: "B***", homeRegion: .globalRegion, tier: .free,
        accessToken: "tok_bill_1", hmacSigningKey: "hmac_bill_secret_1234567890"
      ))
    let sync = BffAccountProfileSync(
      config: config, transport: transport, sessionStore: sessionStore)

    await transport.register(path: ConvergedApiRoute.accountMe.rawValue) { _, _, _, _ in
      let json = """
        {
          "account": {
            "account_id": "acc_bill",
            "support_code": "SUP-BILL-001",
            "display_name": "B***",
            "home_region": "Global-Region",
            "tier": "PLUS",
            "remaining_mc": 300000,
            "granted_mc": 600000,
            "remaining_quota_pct": 50,
            "quota_reset_at_epoch_ms": 1796083200000
          },
          "ios_prefs": null,
          "quota_reference_rates": [
            { "category": "TTS", "points_per_unit": 1.0, "unit_key": "PER_AUDIO_MIN" },
            { "category": "TRANSLATION", "points_per_unit": 0.4, "unit_key": "PER_1K_CHARS" }
          ]
        }
        """
      return (200, Data(json.utf8))
    }

    let snapshot = try #require(await sync.fetchRemoteProfile())
    #expect(snapshot.remainingQuotaPct == 50)
    #expect(snapshot.quotaResetAtEpochMs == 1_796_083_200_000)
    #expect(snapshot.quotaReferenceRates.count == 2)
    #expect(snapshot.quotaReferenceRates[0].formattedRate == "约 1.0 点 / 分钟音频")

    // Legacy stub omitting new fields falls back safely and clamps negative remaining_mc to 0%
    await transport.register(path: ConvergedApiRoute.accountMe.rawValue) { _, _, _, _ in
      let json = """
        {
          "account": {
            "account_id": "acc_bill",
            "display_name": "B***",
            "home_region": "Global-Region",
            "tier": "FREE",
            "remaining_mc": -500,
            "granted_mc": 30000
          },
          "ios_prefs": null
        }
        """
      return (200, Data(json.utf8))
    }
    let legacySnapshot = try #require(await sync.fetchRemoteProfile())
    #expect(legacySnapshot.remainingQuotaPct == 0)
    #expect(legacySnapshot.quotaResetAtEpochMs == nil)
    #expect(legacySnapshot.quotaReferenceRates.isEmpty)
  }

  @Test func `BffSubscriptionSyncClient signs HMAC v3 request and updates session`()
    async throws
  {
    let baseURL = try #require(URL(string: "http://127.0.0.1:8787"))
    let config = BffRuntimeConfig(
      defaultRegion: .globalRegion, baseURL: baseURL, allowsLocalPlaintextHTTP: true)
    let transport = BillingMockTransport()
    let sessionStore = BffSessionStore(
      keychain: InMemoryKeychainVault(), defaultRegion: .globalRegion)
    try await sessionStore.saveSession(
      StoredBffSession(
        accountId: "acc_sub", displayName: "S***", homeRegion: .globalRegion, tier: .free,
        accessToken: "tok_sub_1", hmacSigningKey: "hmac_sub_secret_1234567890"
      ))
    let signer = RequestHmacSigner(
      signingKeyProvider: sessionStore, accessTokenProvider: sessionStore)
    let client = BffSubscriptionSyncClient(
      config: config, transport: transport, sessionStore: sessionStore, signer: signer,
      epochMsProvider: { 1_794_700_000_000 })

    await transport.register(path: ConvergedApiRoute.accountSubscriptionSync.rawValue) {
      _, method, headers, _ in
      let hasHmac = !(headers["X-Payload-HMAC"] ?? "").isEmpty
      let hasNonce = !(headers["X-Nonce"] ?? "").isEmpty
      let hasBearer = headers["Authorization"] == "Bearer tok_sub_1"
      guard method == "POST", hasHmac, hasNonce, hasBearer else { return (401, Data()) }
      let json = """
        {
          "synced": true,
          "idempotent_replay": false,
          "account": {
            "account_id": "acc_sub",
            "support_code": "SUP-SUB-100",
            "display_name": "S***",
            "home_region": "Global-Region",
            "tier": "PRO",
            "remaining_mc": 2380000,
            "granted_mc": 2400000,
            "remaining_quota_pct": 99,
            "quota_reset_at_epoch_ms": 1796083200000
          }
        }
        """
      return (200, Data(json.utf8))
    }

    let outcome = try await client.syncTransaction(
      StoreKitSignedTransaction(
        signedTransactionJws: "header.payload.signature_1234567890",
        productId: StoreKitProductCatalog.proMonthly,
        transactionId: "tx_ios_pro_1",
        environment: .sandbox,
        tier: .pro
      ))
    #expect(outcome.synced)
    #expect(!outcome.idempotentReplay)
    #expect(outcome.summary.tier == .pro)
    #expect(outcome.remainingQuotaPct == 99)
    #expect(await sessionStore.loadSession()?.tier == .pro)
  }
}

private actor BillingMockTransport: StreamingHttpTransport {
  private var handlers: [String: @Sendable (URL, String, [String: String], Data?) -> (Int, Data)] =
    [:]

  func register(
    path: String,
    handler: @escaping @Sendable (URL, String, [String: String], Data?) -> (Int, Data)
  ) {
    handlers[path] = handler
  }

  func fetchData(url: URL, method: String, headers: [String: String], body: Data?)
    async throws -> (statusCode: Int, data: Data)
  {
    if let handler = handlers[url.path] {
      return handler(url, method, headers, body)
    }
    return (404, Data())
  }

  func openSseStream(url: URL, headers: [String: String], body: Data)
    -> AsyncThrowingStream<Data, Error>
  {
    AsyncThrowingStream { $0.finish() }
  }
}

private actor SpyAccountForSupportCode: AccountAuthenticating {
  func currentPhase() async -> AuthPhase { .signedOut }
  nonisolated func phaseUpdates() -> AsyncStream<AuthPhase> { AsyncStream { $0.finish() } }
  func requestEmailCode(email: String) async throws(SignInFailure) -> EmailCodeChallenge {
    throw .networkUnavailable
  }
  func confirmEmailCode(email: String, code: String) async throws(SignInFailure) -> AccountSummary {
    throw .networkUnavailable
  }
  func signInWithApple(credential: AppleSignInCredential) async throws(SignInFailure)
    -> AccountSummary
  { throw .networkUnavailable }
  func signOut() async {}
  func eraseAccountAndLocalData() async throws(AccountErasureFailure) {}
}
