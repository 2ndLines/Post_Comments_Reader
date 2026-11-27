import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

private actor InMemoryPersistenceKeychain: KeychainStoring {
  private var secrets: [String: Data] = [:]

  func saveSecret(_ data: Data, accountKey: String) async throws(StorageSecurityError) {
    secrets[accountKey] = data
  }

  func loadSecret(accountKey: String) async throws(StorageSecurityError) -> Data? {
    secrets[accountKey]
  }

  func deleteSecret(accountKey: String) async throws(StorageSecurityError) {
    secrets.removeValue(forKey: accountKey)
  }

  func wipeAllSecrets() async throws(StorageSecurityError) {
    secrets.removeAll()
  }
}

private actor StubPersistenceTransport: StreamingHttpTransport {
  private var routes: [String: (Int, Data)] = [:]
  private(set) var recordedRequests: [(method: String, path: String, bodyText: String)] = []

  func setRoute(_ pathSuffix: String, status: Int, json: String) {
    routes[pathSuffix] = (status, Data(json.utf8))
  }

  func clearRoutes() {
    routes.removeAll()
  }

  func fetchData(url: URL, method: String, headers: [String: String], body: Data?) async throws
    -> (statusCode: Int, data: Data)
  {
    let bodyText = body.flatMap { String(data: $0, encoding: .utf8) } ?? ""
    recordedRequests.append((method, url.path, bodyText))
    for (suffix, response) in routes where url.path.hasSuffix(suffix) {
      return response
    }
    throw URLError(.notConnectedToInternet)
  }

  func openSseStream(url: URL, headers: [String: String], body: Data)
    -> AsyncThrowingStream<Data, Error>
  {
    AsyncThrowingStream { $0.finish() }
  }
}

private func makeTempDir(_ prefix: String) -> URL {
  FileManager.default.temporaryDirectory
    .appendingPathComponent("\(prefix)_\(UUID().uuidString)", isDirectory: true)
}

@MainActor
struct LocalUserPersistenceTests {
  @Test func `Recommended, favorite, and captured lists survive cold restart offline`() async throws
  {
    let tempDir = makeTempDir("pcr_persist_lib")
    defer { try? FileManager.default.removeItem(at: tempDir) }
    let keychain = InMemoryPersistenceKeychain()
    let config = BffRuntimeConfig(
      defaultRegion: .cnRegion,
      baseURL: URL(string: "http://127.0.0.1:8787") ?? tempDir,
      allowsLocalPlaintextHTTP: true
    )
    let sessionStore = BffSessionStore(keychain: keychain, defaultRegion: .cnRegion)
    try await sessionStore.saveSession(
      StoredBffSession(
        accountId: "acc_alpha", displayName: "Alpha", homeRegion: .cnRegion, tier: .pro,
        accessToken: "tok_alpha", hmacSigningKey: "key_alpha"))

    let transport = StubPersistenceTransport()
    await transport.setRoute(
      ConvergedApiRoute.feedRecommended.rawValue, status: 200,
      json: """
        {"items":[
          {"post_id":"rec_1","title":"持久化推荐帖","source_domain":"example.com",
           "source_url":"https://example.com/1","excerpt":"摘要","media_kind":"NONE",
           "is_sample":false,"is_favorite":false}
        ]}
        """)

    let store1 = try EncryptedLocalUserStateStore(directory: tempDir, keychain: keychain)
    await store1.activateAccount(accountId: "acc_alpha")
    let lib1 = BffPostLibrary(
      config: config, transport: transport, sessionStore: sessionStore,
      postStore: InMemoryFallbackPostStore(), epochMsProvider: { 1_700_000_000_000 },
      localStateStore: store1)

    let fetched = await lib1.posts(in: .recommended)
    #expect(fetched.contains { $0.postId == "rec_1" && $0.title == "持久化推荐帖" })
    try await lib1.setFavorite(postId: "rec_1", isFavorite: true)

    // Cold restart while completely offline: new store + new library instance.
    await transport.clearRoutes()
    let store2 = try EncryptedLocalUserStateStore(directory: tempDir, keychain: keychain)
    await store2.activateAccount(accountId: "acc_alpha")
    let lib2 = BffPostLibrary(
      config: config, transport: transport, sessionStore: sessionStore,
      postStore: InMemoryFallbackPostStore(), epochMsProvider: { 1_700_000_001_000 },
      localStateStore: store2)

    let offlineRecommended = await lib2.posts(in: .recommended)
    let offlineFavorites = await lib2.posts(in: .favorites)
    #expect(offlineRecommended.contains { $0.postId == "rec_1" && $0.title == "持久化推荐帖" })
    #expect(offlineFavorites.map(\.postId) == ["rec_1"])
  }

  @Test func `Playlist order, removals, preferences, notices, and bookmarks survive restart`()
    async throws
  {
    let tempDir = makeTempDir("pcr_persist_queue")
    defer { try? FileManager.default.removeItem(at: tempDir) }
    let keychain = InMemoryPersistenceKeychain()
    let store1 = try EncryptedLocalUserStateStore(
      directory: tempDir.appendingPathComponent("user_state", isDirectory: true),
      keychain: keychain)
    await store1.activateAccount(accountId: "acc_beta")

    let library = StubPostLibrary()
    let queue1 = PersistentPlaybackQueue(
      library: library, localStateStore: store1, epochMsProvider: { 1_000 })
    let sampleCards = StubPostLibrary.catalog.prefix(3)
    await queue1.syncAccountPosts(Array(sampleCards))
    await queue1.moveInQueue(postId: sampleCards[2].postId, toIndex: 0)
    await queue1.removeFromQueue(postId: sampleCards[1].postId)

    var settings = SettingsPreferences()
    settings.appearance = .dark
    settings.defaultRate = 1.5
    settings.isLockScreenPrivacyEnabled = true
    await store1.saveUserPreferences(
      PersistedUserPreferences(
        from: settings, directorPreferences: DirectorPreferences(densityTier: .deep),
        readingModeRaw: ReadingMode.original.rawValue))

    let noticeStore1 = AppNoticeStore(epochMsProvider: { 2_000 }, localStateStore: store1)
    await noticeStore1.record(kind: .postReady, relatedDomain: "example.com")

    let bookmarkDir = tempDir.appendingPathComponent("bookmarks", isDirectory: true)
    let bookmarkStore1 = try FileEncryptedBookmarkStore(directory: bookmarkDir, keychain: keychain)
    try await bookmarkStore1.saveBookmark(
      PlaybackBookmark(
        bookmarkId: "bm_1", postId: "post_a", unitId: "u_1", chapterId: "ch_1",
        offsetMs: 4_500, createdAtEpochMs: 3_000))

    // Cold restart with fresh instances.
    let store2 = try EncryptedLocalUserStateStore(
      directory: tempDir.appendingPathComponent("user_state", isDirectory: true),
      keychain: keychain)
    await store2.activateAccount(accountId: "acc_beta")
    let queue2 = PersistentPlaybackQueue(
      library: library, localStateStore: store2, epochMsProvider: { 4_000 })
    // Syncing again must NOT resurrect the removed post.
    await queue2.syncAccountPosts(Array(sampleCards))
    let restoredQueue = await queue2.queue()
    #expect(restoredQueue.map(\.postId) == [sampleCards[2].postId, sampleCards[0].postId])

    let restoredPrefs = await store2.loadUserPreferences()
    #expect(restoredPrefs?.appearanceRaw == AppearanceMode.dark.rawValue)
    #expect(restoredPrefs?.defaultRate == 1.5)
    #expect(restoredPrefs?.isLockScreenPrivacyEnabled == true)
    #expect(restoredPrefs?.directorPreferences?.densityTier == .deep)

    let noticeStore2 = AppNoticeStore(epochMsProvider: { 5_000 }, localStateStore: store2)
    let restoredNotices = await noticeStore2.notices()
    #expect(restoredNotices.count == 1)
    #expect(restoredNotices.first?.relatedDomain == "example.com")

    let bookmarkStore2 = try FileEncryptedBookmarkStore(directory: bookmarkDir, keychain: keychain)
    let restoredBookmarks = try await bookmarkStore2.loadBookmarks(postId: "post_a")
    #expect(restoredBookmarks.count == 1)
    #expect(restoredBookmarks.first?.offsetMs == 4_500)
  }

  @Test
  func `Current playback postId and subtitle number persist locally, isolate accounts, and shred`()
    async throws
  {
    let tempDir = makeTempDir("pcr_persist_pos")
    defer { try? FileManager.default.removeItem(at: tempDir) }
    let keychain = InMemoryPersistenceKeychain()
    let store1 = try EncryptedLocalUserStateStore(directory: tempDir, keychain: keychain)
    await store1.activateAccount(accountId: "acc_one")
    await store1.saveCurrentPlayback(
      PlaybackPositionRecord(postId: "post_long", subtitleUnitId: "u_c3", subtitleNumber: 4))

    // Cold restart for same account restores exact postId and subtitle number.
    let store2 = try EncryptedLocalUserStateStore(directory: tempDir, keychain: keychain)
    await store2.activateAccount(accountId: "acc_one")
    let restored = await store2.loadCurrentPlayback()
    #expect(restored?.postId == "post_long")
    #expect(restored?.subtitleUnitId == "u_c3")
    #expect(restored?.subtitleNumber == 4)

    // Different account cannot see acc_one's current playback record.
    await store2.activateAccount(accountId: "acc_two")
    #expect(await store2.loadCurrentPlayback() == nil)

    // Pushing preferences to BFF never uploads current playback info.
    let transport = StubPersistenceTransport()
    let config = BffRuntimeConfig(
      defaultRegion: .cnRegion,
      baseURL: URL(string: "http://127.0.0.1:8787") ?? tempDir,
      allowsLocalPlaintextHTTP: true
    )
    let sessionStore = BffSessionStore(keychain: keychain, defaultRegion: .cnRegion)
    try await sessionStore.saveSession(
      StoredBffSession(
        accountId: "acc_one", displayName: "One", homeRegion: .cnRegion, tier: .pro,
        accessToken: "tok_1", hmacSigningKey: "key_1"))
    let profileSync = BffAccountProfileSync(
      config: config, transport: transport, sessionStore: sessionStore)
    await profileSync.pushPreferences(
      targetLanguageCode: "zh-CN", passthroughLanguageCodes: ["zh-CN"],
      directorPreferences: DirectorPreferences())
    let requests = await transport.recordedRequests
    #expect(!requests.isEmpty)
    for req in requests {
      #expect(!req.bodyText.contains("subtitle"))
      #expect(!req.bodyText.contains("post_long"))
    }

    // Shredding wipes all persisted state and encryption key.
    await store2.shredAllUserState()
    let store3 = try EncryptedLocalUserStateStore(directory: tempDir, keychain: keychain)
    await store3.activateAccount(accountId: "acc_one")
    #expect(await store3.loadCurrentPlayback() == nil)
  }

  @Test func `Cold start shows last played post and subtitle number, tap plays that subtitle`()
    async
  {
    let stubController = StubPlaybackController()
    let model = NowPlayingViewModel(
      controller: stubController, resumer: stubController, seeker: stubController,
      epochMsProvider: { 1_000 })
    var jumpedPostId: String?
    var jumpedUnitId: String?
    model.onJumpToUnit = { postId, unitId, _ in
      jumpedPostId = postId
      jumpedUnitId = unitId
    }

    await model.restoreLastPlayback(
      PlaybackPositionRecord(postId: "post_last", subtitleUnitId: "u_c2", subtitleNumber: 3))
    #expect(model.display == .idle)
    #expect(model.activePostId == "post_last")
    #expect(model.canTogglePlayback)
    #expect(model.miniBarSubtitle.contains("#3"))
    #expect(model.restoredPlaybackBannerText?.contains("#3") == true)

    // Tapping play starts directly from that subtitle unit without caching play/pause state.
    await model.togglePlayPause()
    #expect(jumpedPostId == "post_last")
    #expect(jumpedUnitId == "u_c2")
  }
}
