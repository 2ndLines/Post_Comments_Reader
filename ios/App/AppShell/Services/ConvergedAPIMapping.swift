import ConvergedAPI
import Foundation
import SharedKit

/// Builds the generated client (D-I) for the signed-in account's region, or `nil` when signed out.
func makeConvergedAPIClient(
  config: BffRuntimeConfig,
  transport: any StreamingHttpTransport,
  sessionStore: BffSessionStore
) async -> Client? {
  let token = await sessionStore.currentAccessToken()
  guard !token.isEmpty else { return nil }
  let region = await sessionStore.currentRegion()
  return ConvergedAPIClientFactory.makeClient(
    serverURL: config.makeRouter(for: region).baseURL(),
    accessToken: token,
    regionCode: region.rawValue,
    fetch: { url, method, headers, body in
      try await transport.fetchData(url: url, method: method, headers: headers, body: body)
    }
  )
}

/// A value the generated types carry that the domain model has no case for.
struct ConvergedAPIMappingError: Error, Equatable {
  let field: String
  let value: String
}

private func domainValue<T: RawRepresentable>(
  _ raw: some RawRepresentable<String>, as _: T.Type, field: String
) throws -> T where T.RawValue == String {
  guard let value = T(rawValue: raw.rawValue) else {
    throw ConvergedAPIMappingError(field: field, value: raw.rawValue)
  }
  return value
}

extension Components.Schemas.FeedPostCard {
  func toPostCardModel(isFavoriteOverride: Bool) -> PostCardModel {
    PostCardModel(
      postId: postId, title: title, sourceDomain: sourceDomain, sourceUrl: URL(string: sourceUrl),
      excerpt: excerpt, mediaKind: PostMediaKind(rawValue: mediaKind.rawValue) ?? .none,
      isSample: isSample, isFavorite: isFavoriteOverride || isFavorite)
  }
}

extension Components.Schemas.ClientCanonicalPost {
  /// Maps to the domain post after re-computing every unit digest (`CanonicalSpecV2`); a mismatch
  /// blocks the post (`ios/AGENTS.md` §3).
  func toVerifiedCanonicalPost() throws -> CanonicalPost {
    for unit in units {
      let expected = CanonicalSpecV2.computeUnitHashV2(
        unitId: unit.unitId, authorId: unit.authorId, cleanText: unit.cleanText)
      if expected.lowercased() != unit.textSha256.lowercased() {
        throw AudioEngineError.integrityViolation(postId: postId, unitId: unit.unitId)
      }
    }
    let mappedUnits = try units.map { unit in
      CanonicalUnit(
        verifiedUnitId: unit.unitId,
        unitKind: try domainValue(unit.unitKind, as: UnitKind.self, field: "unit_kind"),
        authorId: unit.authorId, isAnonymous: unit.isAnonymous, parentId: unit.parentId,
        lineageDegraded: unit.lineageDegraded,
        mediaOnlyType: try domainValue(
          unit.mediaOnlyType, as: MediaOnlyType.self, field: "media_only_type"),
        upvotes: unit.upvotes, publishedOffsetHours: unit.publishedOffsetHours,
        cleanText: unit.cleanText, textSha256: unit.textSha256)
    }
    return CanonicalPost(
      postId: postId, sourceUrl: sourceUrl, sourceDomain: sourceDomain,
      clientCacheDomain: try domainValue(
        clientCacheDomain, as: CacheDomain.self, field: "client_cache_domain"),
      detectedSourceLang: detectedSourceLang,
      videoChapter: VideoChapterDescriptor(
        hasVideo: videoChapter.hasVideo,
        videoChapterMode: try domainValue(
          videoChapter.videoChapterMode, as: VideoChapterMode.self, field: "video_chapter_mode"),
        detectedAudioLang: videoChapter.detectedAudioLang),
      units: mappedUnits)
  }
}

extension Components.Schemas.ClientAccountSummary {
  /// Exhaustive switches: a new contract case fails compilation instead of falling back silently.
  var domainTier: SubscriptionTier {
    switch tier {
    case .free: .free
    case .plus: .plus
    case .pro: .pro
    }
  }

  var domainHomeRegion: RegionCode {
    switch homeRegion {
    case .cnRegion: .cnRegion
    case .globalRegion: .globalRegion
    }
  }

  /// Same fallback as before the migration: older servers omit `remaining_quota_pct`.
  var resolvedRemainingQuotaPct: Int {
    guard remainingMc > 0 else { return 0 }
    if let remainingQuotaPct {
      return QuotaDisplayFormatter.clampedPercentage(remainingQuotaPct)
    }
    return QuotaDisplayFormatter.clampedPercentage(remainingMc: remainingMc, grantedMc: grantedMc)
  }
}

extension Components.Schemas.LanguagePrefs {
  /// Same fallbacks as the PATCH wire (`BffRemoteLanguagePrefsWire`), which this read path shares.
  var remoteWire: BffRemoteLanguagePrefsWire {
    BffRemoteLanguagePrefsWire(
      targetLang: targetLang.rawValue,
      passthroughLangs: passthroughLangs.map(\.rawValue),
      perPostOverride: perPostOverride.rawValue)
  }
}

extension Components.Schemas.DirectorPrefs {
  func toDirectorPreferences() -> DirectorPreferences? {
    guard
      let mode = DirectorMode(rawValue: playbackStyle.rawValue),
      let density = DensityTier(rawValue: densityTier.rawValue)
    else { return nil }
    return DirectorPreferences(
      mode: mode, densityTier: density, isOpMustRead: opMustRead,
      isPitfallBoostEnabled: pitfallBoost, shouldFilterLowInfo: filterLowInfo)
  }
}

extension Components.Schemas.QuotaReferenceRateItem {
  func toDisplay() -> QuotaReferenceRateDisplay {
    QuotaReferenceRateDisplay(
      category: category.rawValue, pointsPerUnit: pointsPerUnit, unitKey: unitKey.rawValue)
  }
}
