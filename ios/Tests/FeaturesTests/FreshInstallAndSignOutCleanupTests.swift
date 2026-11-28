import CryptoKit
import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

private actor InMemoryInstallSentinelStore: InstallSentinelStoring {
  private var keys: Set<String> = []

  init(initialMarked: Bool = false) {
    if initialMarked {
      keys.insert(FreshInstallKeychainCleaner.sentinelKey)
    }
  }

  func hasSentinel(forKey key: String) async -> Bool {
    keys.contains(key)
  }

  func markSentinel(forKey key: String) async {
    keys.insert(key)
  }
}

private actor LogoutRecordingTransport: StreamingHttpTransport {
  private let shouldFail: Bool
  private(set) var recordedRequests: [(method: String, path: String, authHeader: String?)] = []

  init(shouldFail: Bool = false) {
    self.shouldFail = shouldFail
  }

  func fetchData(url: URL, method: String, headers: [String: String], body: Data?)
    async throws -> (statusCode: Int, data: Data)
  {
    recordedRequests.append((method, url.path, headers["Authorization"]))
    if shouldFail {
      throw URLError(.notConnectedToInternet)
    }
    return (200, Data(#"{"logged_out":true}"#.utf8))
  }

  func openSseStream(url: URL, headers: [String: String], body: Data)
    -> AsyncThrowingStream<Data, Error>
  {
    AsyncThrowingStream { $0.finish() }
  }
}

private struct SecurityTestFixture {
  let tempRoot: URL
  let sharedDir: URL
  let keychain: InMemoryKeychainVault
  let sessionStore: BffSessionStore
  let siteSessions: KeychainSiteSessionManager
  let postStore: EncryptedPostStore
  let audioCache: EncryptedAudioCacheStore
  let bookmarkStore: FileEncryptedBookmarkStore
  let userStateStore: EncryptedLocalUserStateStore
  let accounting: LocalStorageAccounting
  let transport: LogoutRecordingTransport
  let authenticator: BffAccountAuthenticator

  static func make(shouldFailLogout: Bool = false) throws -> SecurityTestFixture {
    let root = FileManager.default.temporaryDirectory
      .appendingPathComponent("pcr_sec_test_\(UUID().uuidString)", isDirectory: true)
    let sharedDir = root.appendingPathComponent("shared", isDirectory: true)
    try FileManager.default.createDirectory(at: sharedDir, withIntermediateDirectories: true)
    let keychain = InMemoryKeychainVault()
    let sessionStore = BffSessionStore(keychain: keychain, defaultRegion: .cnRegion)
    let siteSessions = KeychainSiteSessionManager(keychain: keychain)
    let postStore = try EncryptedPostStore(
      rootDirectory: root.appendingPathComponent("posts", isDirectory: true),
      keychain: keychain
    )
    let audioCache = try EncryptedAudioCacheStore(
      cacheDirectory: root.appendingPathComponent("audio_cache", isDirectory: true),
      keychain: keychain,
      postStore: postStore
    )
    let bookmarkStore = try FileEncryptedBookmarkStore(
      directory: root.appendingPathComponent("bookmarks", isDirectory: true),
      keychain: keychain
    )
    let userStateStore = try EncryptedLocalUserStateStore(
      directory: root.appendingPathComponent("user_state", isDirectory: true),
      keychain: keychain
    )
    let accounting = LocalStorageAccounting(
      baseDirectory: root,
      audioCache: audioCache,
      postStore: postStore,
      userStateStore: userStateStore,
      bookmarkStore: bookmarkStore
    )
    let url = try #require(URL(string: "http://127.0.0.1:8787"))
    let config = BffRuntimeConfig(
      defaultRegion: .cnRegion, baseURL: url, allowsLocalPlaintextHTTP: true)
    let transport = LogoutRecordingTransport(shouldFail: shouldFailLogout)
    let signer = RequestHmacSigner(
      signingKeyProvider: sessionStore, accessTokenProvider: sessionStore)
    let authenticator = BffAccountAuthenticator(
      config: config,
      transport: transport,
      sessionStore: sessionStore,
      signer: signer,
      postStore: postStore,
      epochMsProvider: { 1_700_000_000_000 },
      siteSessions: siteSessions,
      onEraseLocalState: {
        _ = await accounting.clearLocalData()
        FileSignInMarker(directory: sharedDir).write(isSignedIn: false)
      }
    )
    return SecurityTestFixture(
      tempRoot: root,
      sharedDir: sharedDir,
      keychain: keychain,
      sessionStore: sessionStore,
      siteSessions: siteSessions,
      postStore: postStore,
      audioCache: audioCache,
      bookmarkStore: bookmarkStore,
      userStateStore: userStateStore,
      accounting: accounting,
      transport: transport,
      authenticator: authenticator
    )
  }

  func seedAllSensitiveData(postId: String, token: String) async throws {
    let session = StoredBffSession(
      accountId: "acc_sec_1",
      displayName: "Security Tester",
      homeRegion: .cnRegion,
      tier: .plus,
      accessToken: token,
      hmacSigningKey: "hmac_sec_key"
    )
    try await sessionStore.saveSession(session)
    try await siteSessions.storeSiteLogin(
      domain: "v2ex.com",
      cookiePayload: Data("v2ex_cookie_secret".utf8),
      nowEpochMs: 1_700_000_000_000
    )
    try await siteSessions.storeSiteLogin(
      domain: "reddit.com",
      cookiePayload: Data("reddit_cookie_secret".utf8),
      nowEpochMs: 1_700_000_000_100
    )
    let post = CanonicalPost(
      postId: postId,
      sourceUrl: "https://v2ex.com/t/999",
      sourceDomain: "v2ex.com",
      clientCacheDomain: .privateDomain,
      detectedSourceLang: "zh-CN",
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: [
        CanonicalUnit(
          unitId: "u1",
          unitKind: .postBody,
          authorId: "op",
          isAnonymous: false,
          parentId: nil,
          rawText: "敏感帖子正文"
        )
      ]
    )
    try await postStore.savePost(post, nowEpochMs: 1_700_000_000_000)
    let pcmBytes = Data(repeating: 0x5A, count: 256)
    let audioSha = SHA256.hash(data: pcmBytes).map { String(format: "%02x", $0) }.joined()
    try await audioCache.storeVerifiedSegment(
      segmentId: "seg_1",
      postId: postId,
      data: pcmBytes,
      audioSha256: audioSha,
      nowEpochMs: 1_700_000_000_000
    )
    try await bookmarkStore.saveBookmark(
      PlaybackBookmark(
        bookmarkId: "bm_1",
        postId: postId,
        unitId: "u1",
        chapterId: "ch_1",
        offsetMs: 1_200,
        createdAtEpochMs: 1_700_000_000_000
      )
    )
    await userStateStore.activateAccount(accountId: "acc_sec_1")
    await userStateStore.saveUserPreferences(
      PersistedUserPreferences(
        from: SettingsPreferences(),
        directorPreferences: DirectorPreferences(),
        readingModeRaw: "AUTO"
      )
    )
    FileSignInMarker(directory: sharedDir).write(isSignedIn: true)
  }

  func cleanup() {
    try? FileManager.default.removeItem(at: tempRoot)
  }
}

struct FreshInstallAndSignOutCleanupTests {
  @Test
  func freshInstallClearsPreExistingKeychainTokensAndSiteCookiesBeforeSessionLoad() async throws {
    let fixture = try SecurityTestFixture.make()
    defer { fixture.cleanup() }
    try await fixture.seedAllSensitiveData(postId: "post_reinstall", token: "tok_reinstall_old")
    try await fixture.keychain.saveSecret(Data("orphan".utf8), accountKey: "legacy.orphan.key")

    // Simulate a fresh reinstall: UserDefaults sentinel is absent, while Keychain still holds
    // old session tokens, site cookies, and DEKs. Create a fresh BffSessionStore before reading.
    let freshSessionStore = BffSessionStore(keychain: fixture.keychain, defaultRegion: .cnRegion)
    let freshAuth = BffAccountAuthenticator(
      config: BffRuntimeConfig(
        defaultRegion: .cnRegion,
        baseURL: try #require(URL(string: "http://127.0.0.1:8787")),
        allowsLocalPlaintextHTTP: true
      ),
      transport: fixture.transport,
      sessionStore: freshSessionStore,
      signer: RequestHmacSigner(
        signingKeyProvider: freshSessionStore, accessTokenProvider: freshSessionStore),
      postStore: fixture.postStore,
      epochMsProvider: { 1_700_000_000_000 },
      siteSessions: fixture.siteSessions
    )
    let sentinelStore = InMemoryInstallSentinelStore(initialMarked: false)
    let cleaner = FreshInstallKeychainCleaner(
      sentinelStore: sentinelStore,
      keychain: fixture.keychain,
      sessionStore: freshSessionStore,
      siteSessions: fixture.siteSessions,
      postStore: fixture.postStore,
      onEraseLocalStorage: {
        _ = await fixture.accounting.clearLocalData()
        FileSignInMarker(directory: fixture.sharedDir).write(isSignedIn: false)
      }
    )

    let didClean = await cleaner.cleanIfFreshInstall()
    #expect(didClean == true)
    #expect(await sentinelStore.hasSentinel(forKey: FreshInstallKeychainCleaner.sentinelKey))
    #expect(await freshAuth.currentPhase() == .signedOut)
    #expect(await freshSessionStore.loadSession() == nil)
    #expect(await freshSessionStore.currentAccessToken().isEmpty)
    #expect(await fixture.siteSessions.signedInSites().isEmpty)
    #expect(
      try await fixture.keychain.loadSecret(accountKey: BffSessionStore.sessionAccountKey) == nil)
    #expect(
      try await fixture.keychain.loadSecret(
        accountKey: KeychainSiteSessionManager.cookieKey("v2ex.com")) == nil)
    #expect(
      try await fixture.keychain.loadSecret(
        accountKey: KeychainSiteSessionManager.cookieKey("reddit.com")) == nil)
    #expect(try await fixture.keychain.loadSecret(accountKey: "legacy.orphan.key") == nil)
    #expect(await fixture.audioCache.totalCachedBytes() == 0)
    #expect(await fixture.audioCache.hasCompletedSegments(forPostId: "post_reinstall") == false)
    #expect(try await fixture.bookmarkStore.loadBookmarks(postId: "post_reinstall").isEmpty)
    #expect(await fixture.userStateStore.loadUserPreferences() == nil)
    #expect(FileSignInMarker(directory: fixture.sharedDir).isSignedIn() == false)
    await #expect(throws: StorageSecurityError.encryptionKeyUnavailable) {
      _ = try await fixture.postStore.loadPost(postId: "post_reinstall")
    }
  }

  @Test
  func freshInstallClearsEvenIfSessionStorePreviouslyCachedPreWipeSession() async throws {
    let fixture = try SecurityTestFixture.make()
    defer { fixture.cleanup() }
    try await fixture.seedAllSensitiveData(postId: "post_cached", token: "tok_cached_stale")
    // Force in-memory cache population before cleaner runs.
    #expect(await fixture.sessionStore.loadSession()?.accessToken == "tok_cached_stale")

    let sentinelStore = InMemoryInstallSentinelStore(initialMarked: false)
    let cleaner = FreshInstallKeychainCleaner(
      sentinelStore: sentinelStore,
      keychain: fixture.keychain,
      sessionStore: fixture.sessionStore,
      siteSessions: fixture.siteSessions,
      postStore: fixture.postStore,
      onEraseLocalStorage: { _ = await fixture.accounting.clearLocalData() }
    )

    let didClean = await cleaner.cleanIfFreshInstall()
    #expect(didClean == true)
    #expect(await fixture.sessionStore.loadSession() == nil)
    #expect(await fixture.authenticator.currentPhase() == .signedOut)
  }

  @Test
  func subsequentLaunchWithSentinelPreservesKeychainSessionAndSiteCookies() async throws {
    let fixture = try SecurityTestFixture.make()
    defer { fixture.cleanup() }
    try await fixture.seedAllSensitiveData(postId: "post_keep", token: "tok_keep_alive")

    let sentinelStore = InMemoryInstallSentinelStore(initialMarked: true)
    let cleaner = FreshInstallKeychainCleaner(
      sentinelStore: sentinelStore,
      keychain: fixture.keychain,
      sessionStore: fixture.sessionStore,
      siteSessions: fixture.siteSessions,
      postStore: fixture.postStore,
      onEraseLocalStorage: { _ = await fixture.accounting.clearLocalData() }
    )

    let didClean = await cleaner.cleanIfFreshInstall()
    #expect(didClean == false)
    #expect(await fixture.authenticator.currentPhase().isSignedIn == true)
    #expect(await fixture.sessionStore.currentAccessToken() == "tok_keep_alive")
    let domains = Set(await fixture.siteSessions.signedInSites().map(\.domain))
    #expect(domains == Set(["v2ex.com", "reddit.com"]))
    #expect(await fixture.audioCache.hasCompletedSegments(forPostId: "post_keep") == true)
    #expect(try await fixture.postStore.loadPost(postId: "post_keep") != nil)
  }

  @Test
  func userDefaultsSentinelStoreWipesOnceThenPreservesNextSession() async throws {
    let fixture = try SecurityTestFixture.make()
    defer { fixture.cleanup() }
    let suiteName = "com.pcr.test.sentinel.\(UUID().uuidString)"
    defer { UserDefaults().removePersistentDomain(forName: suiteName) }

    try await fixture.seedAllSensitiveData(postId: "post_ud_1", token: "tok_old_ud")
    let store = UserDefaultsInstallSentinelStore(suiteName: suiteName)
    let cleaner = FreshInstallKeychainCleaner(
      sentinelStore: store,
      keychain: fixture.keychain,
      sessionStore: fixture.sessionStore,
      siteSessions: fixture.siteSessions,
      postStore: fixture.postStore,
      onEraseLocalStorage: { _ = await fixture.accounting.clearLocalData() }
    )

    #expect(await cleaner.cleanIfFreshInstall() == true)
    #expect(await fixture.sessionStore.loadSession() == nil)

    // User signs in on this install; next cold launch must keep the new session.
    try await fixture.seedAllSensitiveData(postId: "post_ud_2", token: "tok_new_ud")
    let nextLaunchCleaner = FreshInstallKeychainCleaner(
      sentinelStore: UserDefaultsInstallSentinelStore(suiteName: suiteName),
      keychain: fixture.keychain,
      sessionStore: fixture.sessionStore,
      siteSessions: fixture.siteSessions,
      postStore: fixture.postStore,
      onEraseLocalStorage: { _ = await fixture.accounting.clearLocalData() }
    )
    #expect(await nextLaunchCleaner.cleanIfFreshInstall() == false)
    #expect(await fixture.sessionStore.currentAccessToken() == "tok_new_ud")
  }

  @Test
  func signOutPerformsCryptoShreddingAndClearsAllSiteCredentialsAndAudioCache() async throws {
    let fixture = try SecurityTestFixture.make(shouldFailLogout: false)
    defer { fixture.cleanup() }
    try await fixture.seedAllSensitiveData(postId: "post_signout", token: "tok_signout_123")

    await fixture.authenticator.signOut()

    let requests = await fixture.transport.recordedRequests
    #expect(
      requests.contains {
        $0.method == "POST" && $0.path == ConvergedApiRoute.authLogout.rawValue
          && $0.authHeader == "Bearer tok_signout_123"
      })
    #expect(await fixture.authenticator.currentPhase() == .signedOut)
    #expect(await fixture.sessionStore.loadSession() == nil)
    #expect(await fixture.sessionStore.currentAccessToken().isEmpty)
    #expect(await fixture.siteSessions.signedInSites().isEmpty)
    #expect(
      try await fixture.keychain.loadSecret(
        accountKey: KeychainSiteSessionManager.cookieKey("v2ex.com")) == nil)
    #expect(
      try await fixture.keychain.loadSecret(
        accountKey: KeychainSiteSessionManager.cookieKey("reddit.com")) == nil)
    #expect(await fixture.audioCache.totalCachedBytes() == 0)
    #expect(await fixture.audioCache.hasCompletedSegments(forPostId: "post_signout") == false)
    #expect(try await fixture.bookmarkStore.loadBookmarks(postId: "post_signout").isEmpty)
    #expect(await fixture.userStateStore.loadUserPreferences() == nil)
    #expect(FileSignInMarker(directory: fixture.sharedDir).isSignedIn() == false)
    await #expect(throws: StorageSecurityError.encryptionKeyUnavailable) {
      _ = try await fixture.postStore.loadPost(postId: "post_signout")
    }
  }

  @Test
  func signOutStillCompletesFullLocalWipeWhenRemoteLogoutFailsOffline() async throws {
    let fixture = try SecurityTestFixture.make(shouldFailLogout: true)
    defer { fixture.cleanup() }
    try await fixture.seedAllSensitiveData(postId: "post_offline_out", token: "tok_offline_out")

    await fixture.authenticator.signOut()

    #expect(await fixture.authenticator.currentPhase() == .signedOut)
    #expect(await fixture.sessionStore.loadSession() == nil)
    #expect(await fixture.siteSessions.signedInSites().isEmpty)
    #expect(await fixture.audioCache.totalCachedBytes() == 0)
    await #expect(throws: StorageSecurityError.encryptionKeyUnavailable) {
      _ = try await fixture.postStore.loadPost(postId: "post_offline_out")
    }
  }

  @Test
  func helpPageFaqUsesUnifiedCreditPoolWording() {
    let questions = HelpPage.faq.map(\.question)
    let allText = HelpPage.faq.map { "\($0.question)\($0.answer)" }.joined(separator: "\n")
    #expect(questions.contains { $0.contains("为什么提示本期额度已用完？") })
    #expect(!allText.contains("本月合成时长"))
  }

  @Test
  func privacyManifestIsBundledAndDeclaresNoTrackingAndRequiredApis() throws {
    let manifestURL = try #require(
      Bundle.main.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"))
    let data = try Data(contentsOf: manifestURL)
    let raw = try PropertyListSerialization.propertyList(from: data, format: nil)
    let manifest = try #require(raw as? [String: Any])

    #expect(manifest["NSPrivacyTracking"] as? Bool == false)
    let trackingDomains = try #require(manifest["NSPrivacyTrackingDomains"] as? [String])
    #expect(trackingDomains.isEmpty)

    let apiTypes = try #require(manifest["NSPrivacyAccessedAPITypes"] as? [[String: Any]])
    let reasonsByCategory = Dictionary(
      uniqueKeysWithValues: apiTypes.compactMap { entry -> (String, [String])? in
        guard let category = entry["NSPrivacyAccessedAPIType"] as? String,
          let reasons = entry["NSPrivacyAccessedAPITypeReasons"] as? [String]
        else { return nil }
        return (category, reasons)
      }
    )
    #expect(reasonsByCategory["NSPrivacyAccessedAPICategoryUserDefaults"] == ["CA92.1"])
    #expect(reasonsByCategory["NSPrivacyAccessedAPICategoryFileTimestamp"] == ["C617.1"])
    #expect(reasonsByCategory["NSPrivacyAccessedAPICategoryDiskSpace"] == ["E174.1"])

    let collected = try #require(manifest["NSPrivacyCollectedDataTypes"] as? [[String: Any]])
    let collectedTypes = Set(collected.compactMap { $0["NSPrivacyCollectedDataType"] as? String })
    #expect(
      collectedTypes
        == Set([
          "NSPrivacyCollectedDataTypeEmailAddress",
          "NSPrivacyCollectedDataTypeUserID",
          "NSPrivacyCollectedDataTypePurchaseHistory",
          "NSPrivacyCollectedDataTypeOtherUserContent",
          "NSPrivacyCollectedDataTypeOtherDiagnosticData",
          "NSPrivacyCollectedDataTypeCrashData",
        ]))
    for item in collected {
      #expect(item["NSPrivacyCollectedDataTypeTracking"] as? Bool == false)
    }
  }
}
