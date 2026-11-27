import Foundation
import SharedKit

public struct OnboardingSampleEntry: Codable, Sendable, Equatable {
  public let postId: String
  public let title: String
  public let manifestUrl: URL

  enum CodingKeys: String, CodingKey {
    case postId = "post_id"
    case title
    case manifestUrl = "manifest_url"
  }
}

public struct OnboardingSamplesResponse: Codable, Sendable, Equatable {
  public let samples: [OnboardingSampleEntry]
}

public struct OnboardingSampleManifest: Codable, Sendable, Equatable {
  public let post: CanonicalPost
  public let pregeneratedAudioByUnitId: [String: AudioDescriptor]

  public init(post: CanonicalPost, pregeneratedAudioByUnitId: [String: AudioDescriptor]) {
    self.post = post
    self.pregeneratedAudioByUnitId = pregeneratedAudioByUnitId
  }
}

private struct WireOnboardingSampleManifest: Decodable {
  let postId: String
  let sourceDomain: String
  let detectedSourceLang: String?
  let units: [CanonicalUnitWire]

  enum CodingKeys: String, CodingKey {
    case postId = "post_id"
    case sourceDomain = "source_domain"
    case detectedSourceLang = "detected_source_lang"
    case units
  }
}

/// Fetches static onboarding samples with mandatory Bearer token and home_region binding (SDD v2.7+)
/// and verifies unit SHA-256 integrity before playback (zero quota debit).
public actor OnboardingSampleLoader {
  private let router: RegionalEndpointRouter
  private let transport: any StreamingHttpTransport
  private let accessTokenProvider: any AccessTokenProviding
  private let decoder = JSONDecoder()

  public init(
    router: RegionalEndpointRouter,
    transport: any StreamingHttpTransport,
    accessTokenProvider: any AccessTokenProviding
  ) {
    self.router = router
    self.transport = transport
    self.accessTokenProvider = accessTokenProvider
  }

  public func fetchSampleList(tokenRegion: RegionCode? = nil) async throws
    -> [OnboardingSampleEntry]
  {
    if let tokenRegion, tokenRegion != router.homeRegion {
      throw AudioEngineError.regionBindingMismatch(
        expected: router.homeRegion,
        actual: tokenRegion
      )
    }
    let token = await accessTokenProvider.currentAccessToken()
      .trimmingCharacters(in: .whitespacesAndNewlines)
    guard !token.isEmpty else {
      throw AudioEngineError.httpError(
        statusCode: 401,
        errorCode: "INVALID_AUTH_TOKEN",
        message: "Bearer token is required for onboarding samples.",
        traceId: ""
      )
    }
    let url = router.onboardingSamplesURL()
    let (status, data) = try await transport.fetchData(
      url: url,
      method: "GET",
      headers: [
        "Accept": "application/json",
        "Authorization": "Bearer \(token)",
        "X-Region-Code": router.homeRegion.rawValue,
      ],
      body: nil
    )
    guard status == 200 else {
      throw AudioEngineError.httpError(
        statusCode: status,
        errorCode: "ONBOARDING_FETCH_FAILED",
        message: "Status \(status)",
        traceId: ""
      )
    }
    return try decoder.decode(OnboardingSamplesResponse.self, from: data).samples
  }

  public func loadAndVerifyManifest(from manifestUrl: URL) async throws -> OnboardingSampleManifest
  {
    let (status, data) = try await transport.fetchData(
      url: manifestUrl,
      method: "GET",
      headers: ["Accept": "application/json"],
      body: nil
    )
    guard status == 200 else {
      throw AudioEngineError.httpError(
        statusCode: status,
        errorCode: "ONBOARDING_MANIFEST_FAILED",
        message: "Status \(status)",
        traceId: ""
      )
    }

    if let direct = try? decoder.decode(OnboardingSampleManifest.self, from: data) {
      try verifyUnitsIntegrity(
        postId: direct.post.postId,
        units: direct.post.units.map { CanonicalUnitWire(from: $0) }
      )
      return direct
    }

    let wire = try decoder.decode(WireOnboardingSampleManifest.self, from: data)
    try verifyUnitsIntegrity(postId: wire.postId, units: wire.units)
    return reconstructManifest(from: wire, manifestUrl: manifestUrl)
  }

  private func reconstructManifest(from wire: WireOnboardingSampleManifest, manifestUrl: URL)
    -> OnboardingSampleManifest
  {
    let reconstructedUnits = wire.units.map { unit in
      CanonicalUnit(
        unitId: unit.unitId,
        unitKind: unit.unitKind,
        authorId: unit.authorId,
        isAnonymous: unit.isAnonymous,
        parentId: unit.parentId,
        domConfidence: unit.lineageDegraded ? 0.0 : 1.0,
        lineageThreshold: 0.85,
        mediaOnlyType: unit.mediaOnlyType,
        upvotes: unit.upvotes,
        publishedOffsetHours: unit.publishedOffsetHours,
        rawText: unit.cleanText
      )
    }
    let post = CanonicalPost(
      postId: wire.postId,
      sourceUrl: manifestUrl.absoluteString,
      sourceDomain: wire.sourceDomain,
      clientCacheDomain: .publicDomain,
      detectedSourceLang: wire.detectedSourceLang,
      videoChapter: VideoChapterDescriptor(
        hasVideo: false, videoChapterMode: .none, detectedAudioLang: nil),
      units: reconstructedUnits
    )
    return OnboardingSampleManifest(post: post, pregeneratedAudioByUnitId: [:])
  }

  private func verifyUnitsIntegrity(postId: String, units: [CanonicalUnitWire]) throws {
    for unit in units {
      let computed = DeterministicTextCleaner.computeUnitSha256(
        unitId: unit.unitId,
        authorId: unit.authorId,
        cleanText: unit.cleanText
      )
      if computed.lowercased() != unit.textSha256.lowercased() {
        throw AudioEngineError.integrityViolation(postId: postId, unitId: unit.unitId)
      }
    }
  }
}
