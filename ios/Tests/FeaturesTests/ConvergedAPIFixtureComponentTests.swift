import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

/// Drives the generated OpenAPI client (D-I) with the server-generated shared fixtures in
/// `packages/contracts/fixtures/` (bundled as test resources), so a contract change that the
/// iOS decoders or mappers cannot handle fails here.
private final class FixtureBundleToken {}

private struct ContractFixture {
  let path: String
  let status: Int
  let body: Data

  static func load(_ name: String) throws -> ContractFixture {
    let bundle = Bundle(for: FixtureBundleToken.self)
    let url = try #require(
      bundle.url(forResource: name, withExtension: "json", subdirectory: "fixtures"),
      "fixture \(name) is not bundled")
    let root = try #require(
      try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    let request = try #require(root["request"] as? [String: Any])
    let response = try #require(root["response"] as? [String: Any])
    let body = try #require(response["body"])
    return ContractFixture(
      path: try #require(request["path"] as? String),
      status: try #require(response["status"] as? Int),
      body: try JSONSerialization.data(withJSONObject: body))
  }

  /// The decoded JSON body, for comparing mapped values against what the server sent.
  func json() throws -> [String: Any] {
    try #require(try JSONSerialization.jsonObject(with: body) as? [String: Any])
  }
}

private actor FixtureTransport: StreamingHttpTransport {
  private var responses: [String: (Int, Data)] = [:]
  private(set) var requestedPaths: [String] = []

  func serve(_ fixture: ContractFixture, body: Data? = nil) {
    responses[fixture.path] = (fixture.status, body ?? fixture.body)
  }

  private(set) var requestBodies: [String: Data] = [:]

  func fetchData(url: URL, method: String, headers: [String: String], body: Data?)
    async throws -> (statusCode: Int, data: Data)
  {
    requestedPaths.append(url.path)
    if let body { requestBodies[url.path] = body }
    return responses[url.path] ?? (404, Data())
  }

  func openSseStream(url: URL, headers: [String: String], body: Data)
    -> AsyncThrowingStream<Data, Error>
  {
    AsyncThrowingStream { $0.finish() }
  }
}

private actor InMemoryPostStore: EncryptedPostStoring {
  private var posts: [String: CanonicalPost] = [:]
  func savePost(_ post: CanonicalPost, nowEpochMs: Int64) async throws(StorageSecurityError) {
    posts[post.postId] = post
  }
  func loadPost(postId: String) async throws(StorageSecurityError) -> CanonicalPost? {
    posts[postId]
  }
  func verifyUnitSha256(postId: String, unitId: String, expectedSha256: String)
    async throws(StorageSecurityError) -> Bool
  { false }
  func recordAudioSegment(_ segment: AudioSegmentRecord) async throws(StorageSecurityError) {}
  func enforceStoragePolicy(maxAudioBytes: Int64, retentionDays: Int, nowEpochMs: Int64)
    async throws(StorageSecurityError)
  {}
  func performCryptoShredding(scope: WipeScope) async throws(StorageSecurityError) {}
}

struct ConvergedAPIFixtureComponentTests {
  private struct Harness {
    let transport = FixtureTransport()
    let sessionStore: BffSessionStore
    let config: BffRuntimeConfig

    init() async throws {
      let url = try #require(URL(string: "http://127.0.0.1:8787"))
      config = BffRuntimeConfig(
        defaultRegion: .globalRegion, baseURL: url, allowsLocalPlaintextHTTP: true)
      sessionStore = BffSessionStore(
        keychain: InMemoryKeychainVault(), defaultRegion: .globalRegion)
      try await sessionStore.saveSession(
        StoredBffSession(
          accountId: "usr_fixture_account_01", displayName: "Fixture", homeRegion: .globalRegion,
          tier: .pro, accessToken: "pcr_at_fixture_access_token_01",
          hmacSigningKey: "fixture_hmac_signing_key_01"))
    }

    func library() -> BffPostLibrary {
      BffPostLibrary(
        config: config, transport: transport, sessionStore: sessionStore,
        postStore: InMemoryPostStore(), epochMsProvider: { 1_764_250_000_000 })
    }
  }

  @Test
  func recommendedFeedFixtureDecodesAndMapsEveryCard() async throws {
    let harness = try await Harness()
    let fixture = try ContractFixture.load("feed_recommended.default")
    await harness.transport.serve(fixture)

    let cards = await harness.library().posts(in: .recommended)

    let items = try #require(try fixture.json()["items"] as? [[String: Any]])
    #expect(cards.map(\.postId) == items.compactMap { $0["post_id"] as? String })
    #expect(cards.map(\.title) == items.compactMap { $0["title"] as? String })
  }

  @Test
  func canonicalPostFixturePassesDigestCheckAndMapsUnits() async throws {
    let harness = try await Harness()
    let fixture = try ContractFixture.load("feed_post_canonical.first-post")
    await harness.transport.serve(fixture)
    let postId = try #require(try fixture.json()["post_id"] as? String)

    let post = try #require(try await harness.library().loadOrFetchCanonicalPost(postId: postId))

    let units = try #require(try fixture.json()["units"] as? [[String: Any]])
    #expect(post.units.map(\.unitId) == units.compactMap { $0["unit_id"] as? String })
    #expect(post.units.map(\.textSha256) == units.compactMap { $0["text_sha256"] as? String })
  }

  @Test
  func tamperedUnitTextIsRejectedByTheDigestCheck() async throws {
    let harness = try await Harness()
    let fixture = try ContractFixture.load("feed_post_canonical.first-post")
    var json = try fixture.json()
    var units = try #require(json["units"] as? [[String: Any]])
    units[0]["clean_text"] = "tampered text"
    json["units"] = units
    await harness.transport.serve(fixture, body: try JSONSerialization.data(withJSONObject: json))
    let postId = try #require(json["post_id"] as? String)

    await #expect(throws: AudioEngineError.self) {
      _ = try await harness.library().loadOrFetchCanonicalPost(postId: postId)
    }
  }

  @Test
  func notFoundFixtureYieldsNoPost() async throws {
    let harness = try await Harness()
    let fixture = try ContractFixture.load("feed_post_canonical.not-found-404")
    await harness.transport.serve(fixture)

    let post = try await harness.library().loadOrFetchCanonicalPost(
      postId: "post_does_not_exist")

    #expect(post == nil)
    #expect(await harness.transport.requestedPaths.contains(fixture.path))
  }

  @Test
  func accountMeFixtureMapsSummaryQuotaAndPreferences() async throws {
    let harness = try await Harness()
    let fixture = try ContractFixture.load("account_me.pro-seed")
    await harness.transport.serve(fixture)
    let account = try #require(try fixture.json()["account"] as? [String: Any])
    let rates = try #require(try fixture.json()["quota_reference_rates"] as? [Any])

    let profileSync = BffAccountProfileSync(
      config: harness.config, transport: harness.transport, sessionStore: harness.sessionStore)
    let snapshot = try #require(await profileSync.fetchRemoteProfile())

    #expect(snapshot.summary.tier == .pro)
    #expect(snapshot.summary.homeRegion == .globalRegion)
    #expect(snapshot.remainingMc == account["remaining_mc"] as? Int)
    #expect(snapshot.summary.supportCode == account["support_code"] as? String)
    #expect(snapshot.quotaReferenceRates.count == rates.count)
  }

  @Test
  func accountPostsFixtureDecodes() async throws {
    let harness = try await Harness()
    let fixture = try ContractFixture.load("account_posts.pro-seed")
    await harness.transport.serve(fixture)

    let cards = await harness.library().refreshAccountPosts()

    let items = try #require(try fixture.json()["items"] as? [[String: Any]])
    #expect(cards.map(\.postId) == items.compactMap { $0["post_id"] as? String })
    #expect(await harness.transport.requestedPaths.contains(fixture.path))
  }

  @Test
  func preferencesPatchSendsTheContractBody() async throws {
    let harness = try await Harness()
    let profileSync = BffAccountProfileSync(
      config: harness.config, transport: harness.transport, sessionStore: harness.sessionStore)

    await profileSync.pushPreferences(
      targetLanguageCode: "en-US", passthroughLanguageCodes: ["ja-JP"],
      directorPreferences: DirectorPreferences(
        mode: .fireside, densityTier: .deep, isOpMustRead: true, isPitfallBoostEnabled: false,
        shouldFilterLowInfo: true))

    let body = try #require(
      await harness.transport.requestBodies[ConvergedApiRoute.accountPreferences.rawValue])
    let json = try #require(try JSONSerialization.jsonObject(with: body) as? [String: Any])
    let language = try #require(json["language_prefs"] as? [String: Any])
    let director = try #require(json["director_prefs"] as? [String: Any])
    #expect(language["target_lang"] as? String == "en-US")
    #expect(language["passthrough_langs"] as? [String] == ["ja-JP"])
    #expect(director["playback_style"] as? String == "FIRESIDE")
    #expect(director["density_tier"] as? String == "DEEP")
    #expect(director["pitfall_boost"] as? Bool == false)
  }

  @Test
  func emailCodeVerifyFixtureSignsInAndStoresTheSession() async throws {
    let harness = try await Harness()
    await harness.sessionStore.clearSession()
    let fixture = try ContractFixture.load("auth_email_code_verify.new-account")
    await harness.transport.serve(fixture)
    let auth = BffAccountAuthenticator(
      config: harness.config, transport: harness.transport, sessionStore: harness.sessionStore,
      signer: RequestHmacSigner(
        signingKeyProvider: harness.sessionStore, accessTokenProvider: harness.sessionStore),
      postStore: InMemoryPostStore(), epochMsProvider: { 1_764_250_000_000 })

    let summary = try await auth.confirmEmailCode(email: "fixture_reader@pcr.test", code: "000000")

    let account = try #require(try fixture.json()["account"] as? [String: Any])
    let session = try #require(try fixture.json()["session"] as? [String: Any])
    #expect(summary.displayName == account["display_name"] as? String)
    let stored = try #require(await harness.sessionStore.loadSession())
    #expect(stored.accountId == account["account_id"] as? String)
    #expect(stored.accessToken == session["access_token"] as? String)
    #expect(stored.signInMethod == .email)
  }
}
