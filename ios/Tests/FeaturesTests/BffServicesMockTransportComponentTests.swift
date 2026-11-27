import CryptoKit
import Foundation
import Security
import SharedKit
import Testing

@testable import PostCommentsReader

private actor MockBffTransport: StreamingHttpTransport {
  private var handlers: [String: @Sendable (URL, String, [String: String], Data?) -> (Int, Data)] =
    [:]
  private(set) var recordedRequests: [(method: String, path: String, headers: [String: String])] =
    []

  func register(
    path: String,
    handler: @escaping @Sendable (URL, String, [String: String], Data?) -> (Int, Data)
  ) {
    handlers[path] = handler
  }

  func fetchData(url: URL, method: String, headers: [String: String], body: Data?)
    async throws -> (statusCode: Int, data: Data)
  {
    let path = url.path
    recordedRequests.append((method, path, headers))
    if let handler = handlers[path] {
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

private actor MemoryEncryptedStore: EncryptedPostStoring {
  private(set) var posts: [String: CanonicalPost] = [:]
  private(set) var shreddedAllCount = 0

  func savePost(_ post: CanonicalPost, nowEpochMs: Int64) async throws(StorageSecurityError) {
    posts[post.postId] = post
  }

  func loadPost(postId: String) async throws(StorageSecurityError) -> CanonicalPost? {
    posts[postId]
  }

  func verifyUnitSha256(postId: String, unitId: String, expectedSha256: String)
    async throws(StorageSecurityError) -> Bool
  {
    posts[postId]?.units.first(where: { $0.unitId == unitId })?.textSha256 == expectedSha256
  }

  func recordAudioSegment(_ segment: AudioSegmentRecord) async throws(StorageSecurityError) {}

  func enforceStoragePolicy(maxAudioBytes: Int64, retentionDays: Int, nowEpochMs: Int64)
    async throws(StorageSecurityError)
  {}

  func performCryptoShredding(scope: WipeScope) async throws(StorageSecurityError) {
    if case .allLocalUserData = scope {
      shreddedAllCount += 1
      posts.removeAll()
    }
  }
}

private actor SpyPlaybackCore: PlaybackControlling {
  private(set) var offlineStartedPostIds: [String] = []
  func currentState() async -> PlaybackSessionState { .idle }
  func startPlayback(postId: String, preferences: DirectorPreferences) async throws {}
  func pausePlayback() async {}
  func resumePlayback() async {}
  func setPlaybackRate(_ rate: Double) async {}
  func seek(toMilliseconds positionMs: Int) async {}
  func handleRemoteNextChapter() async {}
  func handleRemotePreviousOrRewind(prevGuardSec: Double, rewindStepSec: Double) async {}
  func addBookmarkAtCurrentPosition(nowEpochMs: Int64) async throws {}
  func setLockScreenPrivacyEnabled(_ isEnabled: Bool) async {}
  func startOfflineReading(postId: String) async throws {
    offlineStartedPostIds.append(postId)
  }
}

struct BffServicesMockTransportComponentTests {
  private static func makeLocalConfig() throws -> BffRuntimeConfig {
    let url = try #require(URL(string: "http://127.0.0.1:8787"))
    return BffRuntimeConfig(
      defaultRegion: .cnRegion, baseURL: url, allowsLocalPlaintextHTTP: true)
  }

  @Test
  func bffAuthenticatorSignsInPersistsKeychainSessionAndErasesWithHmac() async throws {
    let config = try Self.makeLocalConfig()
    let transport = MockBffTransport()
    let keychain = InMemoryKeychainVault()
    let sessionStore = BffSessionStore(keychain: keychain, defaultRegion: .cnRegion)
    let signer = RequestHmacSigner(
      signingKeyProvider: sessionStore, accessTokenProvider: sessionStore)
    let postStore = MemoryEncryptedStore()
    let auth = BffAccountAuthenticator(
      config: config, transport: transport, sessionStore: sessionStore,
      signer: signer, postStore: postStore, epochMsProvider: { 1_700_000_000_000 }
    )

    await transport.register(path: ConvergedApiRoute.authEmailCodeSend.rawValue) { _, _, _, _ in
      let json =
        #"{"resend_cooldown_sec":120,"issued_at_epoch_ms":1700000000000,"dev_preview_code":"654321"}"#
      return (200, Data(json.utf8))
    }
    await transport.register(path: ConvergedApiRoute.authEmailCodeVerify.rawValue) { _, _, _, _ in
      let json = """
        {
          "account": {
            "account_id": "acc_1",
            "display_name": "Test Listener",
            "home_region": "CN-Region",
            "tier": "PLUS",
            "support_code": "SUP-TEST-123",
            "remaining_mc": 1800000,
            "granted_mc": 3000000
          },
          "session": {
            "access_token": "tok_real_123",
            "home_region": "CN-Region",
            "hmac_signing_key": "hmac_secret_abc"
          }
        }
        """
      return (200, Data(json.utf8))
    }
    await transport.register(path: ConvergedApiRoute.accountErasure.rawValue) { _, _, headers, _ in
      let hasHmac = !(headers["X-Payload-HMAC"] ?? "").isEmpty
      let hasBearer = headers["Authorization"] == "Bearer tok_real_123"
      return (hasHmac && hasBearer ? 200 : 401, Data(#"{"erased":true}"#.utf8))
    }

    let challenge = try await auth.requestEmailCode(email: "user@example.com")
    #expect(challenge.resendCooldownSec == 120)
    #if DEBUG
      #expect(challenge.devPreviewCode == "654321")
    #endif

    let summary = try await auth.confirmEmailCode(email: "user@example.com", code: "654321")
    #expect(summary.displayName == "Test Listener")
    #expect(summary.tier == .plus)
    #expect(summary.remainingMc == 1_800_000)
    #expect(summary.supportCode == "SUP-TEST-123")
    #expect(await auth.currentPhase() == .signedIn(summary))
    #expect(await sessionStore.currentAccessToken() == "tok_real_123")

    try await auth.eraseAccountAndLocalData()
    #expect(await auth.currentPhase() == .signedOut)
    #expect(await postStore.shreddedAllCount == 1)
    #expect(await sessionStore.currentAccessToken().isEmpty)
  }

  @Test
  func bffPostLibraryFetchesRecommendedFeedVerifiesCanonicalShaAndFeedsQueue() async throws {
    let config = try Self.makeLocalConfig()
    let transport = MockBffTransport()
    let keychain = InMemoryKeychainVault()
    let sessionStore = BffSessionStore(keychain: keychain, defaultRegion: .cnRegion)
    try await sessionStore.saveSession(
      StoredBffSession(
        accountId: "acc_1", displayName: "Test", homeRegion: .cnRegion, tier: .plus,
        accessToken: "tok_feed", hmacSigningKey: "key_feed"
      )
    )
    let postStore = MemoryEncryptedStore()
    let library = BffPostLibrary(
      config: config, transport: transport, sessionStore: sessionStore,
      postStore: postStore, epochMsProvider: { 1_700_000_000_000 }
    )

    let bodySha = DeterministicTextCleaner.computeUnitSha256(
      unitId: "u1", authorId: "op", cleanText: "真实后端推荐正文")
    await transport.register(path: ConvergedApiRoute.feedRecommended.rawValue) { _, _, _, _ in
      let json = """
        {
          "items": [
            {
              "post_id": "rec_1",
              "title": "后端推荐第一篇",
              "source_domain": "v2ex.com",
              "source_url": "https://v2ex.com/t/42",
              "excerpt": "推荐摘要",
              "media_kind": "NONE",
              "is_sample": true,
              "is_favorite": false
            }
          ]
        }
        """
      return (200, Data(json.utf8))
    }
    await transport.register(
      path:
        "/\(ConvergedApiRoute.feedPostCanonical.relativePath(substituting: ["postId": "rec_1"]))"
    ) { _, _, _, _ in
      let json = """
        {
          "post_id": "rec_1",
          "source_url": "https://v2ex.com/t/42",
          "source_domain": "v2ex.com",
          "client_cache_domain": "PUBLIC",
          "detected_source_lang": "zh-CN",
          "video_chapter": {
            "has_video": false,
            "video_chapter_mode": "NONE",
            "detected_audio_lang": null
          },
          "units": [
            {
              "unit_id": "u1",
              "unit_kind": "POST_BODY",
              "author_id": "op",
              "is_anonymous": false,
              "parent_id": null,
              "lineage_degraded": false,
              "media_only_type": "NONE",
              "upvotes": 0,
              "published_offset_hours": 0,
              "clean_text": "真实后端推荐正文",
              "text_sha256": "\(bodySha)"
            }
          ]
        }
        """
      return (200, Data(json.utf8))
    }

    let cards = await library.posts(in: .recommended)
    #expect(cards.count == 1)
    #expect(cards.first?.sourceUrl?.absoluteString == "https://v2ex.com/t/42")

    let queue = PersistentPlaybackQueue(library: library)
    await queue.appendToQueue(postId: "rec_1")
    let queued = await queue.queue()
    #expect(queued.map(\.postId) == ["rec_1"])

    let canonical = try await library.loadOrFetchCanonicalPost(postId: "rec_1")
    #expect(canonical?.units.first?.cleanText == "真实后端推荐正文")
    #expect(try await postStore.loadPost(postId: "rec_1") != nil)
  }

  @Test
  func bffQuotaServiceTriggersExhaustedNoticeAndStartsLocalReading() async throws {
    let config = try Self.makeLocalConfig()
    let transport = MockBffTransport()
    let keychain = InMemoryKeychainVault()
    let sessionStore = BffSessionStore(keychain: keychain, defaultRegion: .cnRegion)
    try await sessionStore.saveSession(
      StoredBffSession(
        accountId: "acc_1", displayName: "Test", homeRegion: .cnRegion, tier: .free,
        accessToken: "tok_quota", hmacSigningKey: "key_quota"
      )
    )
    let notices = AppNoticeStore(epochMsProvider: { 100 })
    let spyPlayback = SpyPlaybackCore()
    let quotaService = BffQuotaGateService(
      config: config, transport: transport, sessionStore: sessionStore,
      playbackController: spyPlayback, postStore: MemoryEncryptedStore(), notices: notices
    )

    await transport.register(path: ConvergedApiRoute.accountMe.rawValue) { _, _, _, _ in
      let json = """
        {
          "account": {
            "account_id": "acc_1",
            "display_name": "Test",
            "home_region": "CN-Region",
            "tier": "FREE",
            "remaining_mc": 0,
            "granted_mc": 120000
          }
        }
        """
      return (200, Data(json.utf8))
    }

    let status = await quotaService.status(forPostId: "post_any")
    #expect(status.remainingMc == 0)
    #expect(status.grantedMc == 120_000)
    #expect(status.tier == .free)
    let recordedNotices = await notices.notices()
    #expect(recordedNotices.first?.kind == .quotaExhausted)

    await quotaService.startLocalReading(postId: "post_any")
    #expect(await spyPlayback.offlineStartedPostIds == ["post_any"])
  }

  @Test
  func inboxKeyBootstrapExports32BytePublicKeyWithoutExposingPrivateKey() async throws {
    let tempDir = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_key_bootstrap_\(UUID().uuidString)", isDirectory: true)
    defer { try? FileManager.default.removeItem(at: tempDir) }

    let keychain = InMemoryKeychainVault()
    let bootstrap = InboxKeyBootstrap(keychain: keychain, sharedContainerDirectory: tempDir)
    await bootstrap.ensurePublicKeyExported()

    let pubURL = tempDir.appendingPathComponent(InboxKeyBootstrap.publicKeyFileName)
    let pubData = try Data(contentsOf: pubURL)
    let privData = try #require(
      try await keychain.loadSecret(accountKey: InboxKeyBootstrap.privateKeyAccountKey))
    #expect(pubData.count == 32)
    #expect(pubData != privData)
  }

  @Test
  func simulatorResilientKeychainFallsBackToMemoryOnMissingEntitlement() async throws {
    let missingEntitlementKeychain = MissingEntitlementKeychainStub()
    let vault = SimulatorResilientKeychainVault(primary: missingEntitlementKeychain)
    let payload = Data("session_bytes".utf8)
    try await vault.saveSecret(payload, accountKey: "bff.session.v1")
    let loaded = try await vault.loadSecret(accountKey: "bff.session.v1")
    #expect(loaded == payload)
    try await vault.deleteSecret(accountKey: "bff.session.v1")
    #expect(try await vault.loadSecret(accountKey: "bff.session.v1") == nil)
  }

  #if DEBUG
    @Test
    func debugPasswordSignInLogsIntoPreRegisteredGlobalProAccount() async throws {
      let config = try Self.makeLocalConfig()
      let transport = MockBffTransport()
      let keychain = InMemoryKeychainVault()
      let sessionStore = BffSessionStore(keychain: keychain, defaultRegion: .cnRegion)
      let signer = RequestHmacSigner(
        signingKeyProvider: sessionStore, accessTokenProvider: sessionStore)
      let auth = BffAccountAuthenticator(
        config: config, transport: transport, sessionStore: sessionStore,
        signer: signer, postStore: MemoryEncryptedStore(), epochMsProvider: { 1_700_000_000_000 }
      )
      await transport.register(path: ConvergedApiRoute.authLogin.rawValue) { _, _, _, _ in
        let json = """
          {
            "account": {
              "account_id": "usr_test_bench",
              "display_name": "Test Bench",
              "home_region": "Global-Region",
              "tier": "PRO",
              "support_code": "SUP-PRO-001",
              "remaining_mc": 240000,
              "granted_mc": 240000
            },
            "session": {
              "access_token": "tok_bench_pro",
              "home_region": "Global-Region",
              "hmac_signing_key": "hmac_global_secret"
            }
          }
          """
        return (200, Data(json.utf8))
      }

      let summary = try await auth.signInWithPassword(
        email: "test_bench@gmail.com", password: "test123456")
      #expect(summary.displayName == "Test Bench")
      #expect(summary.homeRegion == .globalRegion)
      #expect(summary.tier == .pro)
      #expect(await sessionStore.currentRegion() == .globalRegion)
      #expect(await sessionStore.currentAccessToken() == "tok_bench_pro")
    }
  #endif

  @Test
  func accountPostsSyncIntoPlaylistAndProfileSyncAppliesWorkbenchEdits() async throws {
    let config = try Self.makeLocalConfig()
    let transport = MockBffTransport()
    let keychain = InMemoryKeychainVault()
    let sessionStore = BffSessionStore(keychain: keychain, defaultRegion: .globalRegion)
    try await sessionStore.saveSession(
      StoredBffSession(
        accountId: "usr_test_bench", displayName: "Test Bench", homeRegion: .globalRegion,
        tier: .pro, accessToken: "tok_sync", hmacSigningKey: "hmac_sync"
      )
    )
    let postStore = MemoryEncryptedStore()
    let library = BffPostLibrary(
      config: config, transport: transport, sessionStore: sessionStore,
      postStore: postStore, epochMsProvider: { 1_700_000_000_000 }
    )
    let queue = PersistentPlaybackQueue(library: library)
    let bodySha = DeterministicTextCleaner.computeUnitSha256(
      unitId: "u_ws_1", authorId: "op_ws", cleanText: "工作台同步正文")

    await transport.register(path: ConvergedApiRoute.accountPosts.rawValue) { _, _, _, _ in
      let json = """
        {
          "items": [
            {
              "post_id": "ws_post_1",
              "title": "工作台导入帖",
              "source_domain": "news.ycombinator.com",
              "source_url": "https://news.ycombinator.com/item?id=101",
              "excerpt": "工作台同步正文",
              "media_kind": "NONE",
              "is_sample": false,
              "is_favorite": false,
              "estimated_duration_sec": 95
            }
          ]
        }
        """
      return (200, Data(json.utf8))
    }
    await transport.register(
      path:
        "/\(ConvergedApiRoute.accountPostCanonical.relativePath(substituting: ["postId": "ws_post_1"]))"
    ) { _, _, _, _ in
      let json = """
        {
          "post_id": "ws_post_1",
          "source_url": "https://news.ycombinator.com/item?id=101",
          "source_domain": "news.ycombinator.com",
          "client_cache_domain": "PUBLIC",
          "detected_source_lang": "zh-CN",
          "video_chapter": {
            "has_video": false,
            "video_chapter_mode": "NONE",
            "detected_audio_lang": null
          },
          "units": [
            {
              "unit_id": "u_ws_1",
              "unit_kind": "POST_BODY",
              "author_id": "op_ws",
              "is_anonymous": false,
              "parent_id": null,
              "lineage_degraded": false,
              "media_only_type": "NONE",
              "upvotes": 0,
              "published_offset_hours": 0,
              "clean_text": "工作台同步正文",
              "text_sha256": "\(bodySha)"
            }
          ]
        }
        """
      return (200, Data(json.utf8))
    }
    await transport.register(path: ConvergedApiRoute.accountMe.rawValue) { _, _, _, _ in
      let json = """
        {
          "account": {
            "account_id": "usr_test_bench",
            "display_name": "Bench Updated",
            "home_region": "Global-Region",
            "tier": "PLUS",
            "remaining_mc": 900000,
            "granted_mc": 1200000
          },
          "ios_prefs": {
            "language_prefs": {
              "target_lang": "en-US",
              "passthrough_langs": ["en-US", "ja-JP"],
              "per_post_override": "AUTO"
            },
            "director_prefs": {
              "playback_style": "FIRESIDE",
              "density_tier": "DEEP",
              "op_must_read": false,
              "pitfall_boost": true,
              "filter_low_info": false
            }
          }
        }
        """
      return (200, Data(json.utf8))
    }
    await transport.register(path: ConvergedApiRoute.accountPreferences.rawValue) { _, _, _, _ in
      return (200, Data(#"{}"#.utf8))
    }

    let accountCards = await library.refreshAccountPosts()
    await queue.syncAccountPosts(accountCards)
    #expect(await queue.queue().map(\.postId) == ["ws_post_1"])
    #expect(await library.posts(in: .favorites).isEmpty)

    let canonical = try await library.loadOrFetchCanonicalPost(postId: "ws_post_1")
    #expect(canonical?.units.first?.cleanText == "工作台同步正文")

    let profileSync = BffAccountProfileSync(
      config: config, transport: transport, sessionStore: sessionStore)
    let snapshot = try #require(await profileSync.fetchRemoteProfile())
    #expect(snapshot.summary.displayName == "Bench Updated")
    #expect(snapshot.summary.tier == .plus)
    #expect(snapshot.targetLanguageCode == "en-US")
    #expect(snapshot.passthroughLanguageCodes == ["en-US", "ja-JP"])
    #expect(snapshot.directorPreferences?.mode == .fireside)
    #expect(snapshot.directorPreferences?.densityTier == .deep)
    #expect(await sessionStore.loadSession()?.displayName == "Bench Updated")

    await profileSync.pushPreferences(
      targetLanguageCode: "ja-JP",
      passthroughLanguageCodes: ["ja-JP"],
      directorPreferences: DirectorPreferences(mode: .soloRadio, densityTier: .brief)
    )
    let recorded = await transport.recordedRequests
    #expect(
      recorded.contains {
        $0.method == "PATCH" && $0.path == ConvergedApiRoute.accountPreferences.rawValue
      })
  }

  @Test
  func bffAuthenticatorMapsHttp404ToEndpointMismatch() async throws {
    let config = try Self.makeLocalConfig()
    let transport = MockBffTransport()
    let keychain = InMemoryKeychainVault()
    let sessionStore = BffSessionStore(keychain: keychain, defaultRegion: .cnRegion)
    let signer = RequestHmacSigner(
      signingKeyProvider: sessionStore, accessTokenProvider: sessionStore)
    let auth = BffAccountAuthenticator(
      config: config, transport: transport, sessionStore: sessionStore,
      signer: signer, postStore: MemoryEncryptedStore(), epochMsProvider: { 1_700_000_000_000 }
    )
    await #expect(throws: SignInFailure.endpointMismatch) {
      _ = try await auth.requestEmailCode(email: "user@example.com")
    }
  }
}

private actor MissingEntitlementKeychainStub: KeychainStoring {
  func saveSecret(_ data: Data, accountKey: String) async throws(StorageSecurityError) {
    throw .keychainOperationFailed(status: errSecMissingEntitlement)
  }
  func loadSecret(accountKey: String) async throws(StorageSecurityError) -> Data? {
    throw .keychainOperationFailed(status: errSecMissingEntitlement)
  }
  func deleteSecret(accountKey: String) async throws(StorageSecurityError) {
    throw .keychainOperationFailed(status: errSecMissingEntitlement)
  }
  func wipeAllSecrets() async throws(StorageSecurityError) {
    throw .keychainOperationFailed(status: errSecMissingEntitlement)
  }
}
