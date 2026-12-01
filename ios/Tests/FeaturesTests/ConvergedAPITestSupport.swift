import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

/// Drives the generated OpenAPI client (D-I) with the server-generated shared fixtures in
/// `packages/contracts/fixtures/` (bundled as test resources), so a contract change that the
/// iOS decoders or mappers cannot handle fails here.
final class FixtureBundleToken {}

struct ContractFixture {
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

actor FixtureTransport: StreamingHttpTransport {
  private var responses: [String: (Int, Data)] = [:]
  private(set) var requestedPaths: [String] = []

  func serve(_ fixture: ContractFixture, body: Data? = nil) {
    responses[fixture.path] = (fixture.status, body ?? fixture.body)
  }

  private(set) var requestBodies: [String: Data] = [:]
  private(set) var requestHeaders: [String: [String: String]] = [:]

  func serve(path: String, status: Int, json: String) {
    responses[path] = (status, Data(json.utf8))
  }

  func fetchData(url: URL, method: String, headers: [String: String], body: Data?)
    async throws -> (statusCode: Int, data: Data)
  {
    requestedPaths.append(url.path)
    if let body { requestBodies[url.path] = body }
    requestHeaders[url.path] = headers
    return responses[url.path] ?? (404, Data())
  }

  func openSseStream(url: URL, headers: [String: String], body: Data)
    -> AsyncThrowingStream<Data, Error>
  {
    AsyncThrowingStream { $0.finish() }
  }
}

actor InMemoryPostStore: EncryptedPostStoring {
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

struct ConvergedAPIHarness {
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

  /// The production provider over the fixture transport: these are client-and-mapping tests that
  /// drive the real generated decoders with the shared fixtures (ADR 0011 keeps them transport-level).
  var clients: GeneratedConvergedClientProvider {
    GeneratedConvergedClientProvider(config: config, transport: transport)
  }

  func library() -> BffPostLibrary {
    BffPostLibrary(
      clients: clients, sessionStore: sessionStore,
      postStore: InMemoryPostStore(), epochMsProvider: { 1_764_250_000_000 })
  }
}
