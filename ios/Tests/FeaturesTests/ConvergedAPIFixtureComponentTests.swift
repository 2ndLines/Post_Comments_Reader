import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

struct ConvergedAPIFixtureComponentTests {
  @Test
  func recommendedFeedFixtureDecodesAndMapsEveryCard() async throws {
    let harness = try await ConvergedAPIHarness()
    let fixture = try ContractFixture.load("feed_recommended.default")
    await harness.transport.serve(fixture)

    let cards = await harness.library().posts(in: .recommended)

    let items = try #require(try fixture.json()["items"] as? [[String: Any]])
    #expect(cards.map(\.postId) == items.compactMap { $0["post_id"] as? String })
    #expect(cards.map(\.title) == items.compactMap { $0["title"] as? String })
  }

  @Test
  func canonicalPostFixturePassesDigestCheckAndMapsUnits() async throws {
    let harness = try await ConvergedAPIHarness()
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
    let harness = try await ConvergedAPIHarness()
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
    let harness = try await ConvergedAPIHarness()
    let fixture = try ContractFixture.load("feed_post_canonical.not-found-404")
    await harness.transport.serve(fixture)

    let post = try await harness.library().loadOrFetchCanonicalPost(
      postId: "post_does_not_exist")

    #expect(post == nil)
    #expect(await harness.transport.requestedPaths.contains(fixture.path))
  }

  @Test
  func accountMeFixtureMapsSummaryQuotaAndPreferences() async throws {
    let harness = try await ConvergedAPIHarness()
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
    let harness = try await ConvergedAPIHarness()
    let fixture = try ContractFixture.load("account_posts.pro-seed")
    await harness.transport.serve(fixture)

    let cards = await harness.library().refreshAccountPosts()

    let items = try #require(try fixture.json()["items"] as? [[String: Any]])
    #expect(cards.map(\.postId) == items.compactMap { $0["post_id"] as? String })
    #expect(await harness.transport.requestedPaths.contains(fixture.path))
  }

  @Test
  func preferencesPatchSendsTheContractBody() async throws {
    let harness = try await ConvergedAPIHarness()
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
    let harness = try await ConvergedAPIHarness()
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
