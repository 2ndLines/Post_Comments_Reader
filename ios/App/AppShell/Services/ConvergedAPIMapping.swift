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
  return makeConvergedAPIClient(
    config: config, transport: transport, accessToken: token, region: region)
}

/// Same client for services that read the token and home region from the stored session;
/// `accessToken: nil` for the unauthenticated sign-in routes.
func makeConvergedAPIClient(
  config: BffRuntimeConfig,
  transport: any StreamingHttpTransport,
  accessToken: String?,
  region: RegionCode
) -> Client {
  ConvergedAPIClientFactory.makeClient(
    serverURL: config.makeRouter(for: region).baseURL(),
    accessToken: accessToken,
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
      estimatedDurationSec: estimatedDurationSec, isSample: isSample,
      isFavorite: isFavoriteOverride || isFavorite)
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
  /// Same fallbacks the hand-written wire used: unknown codes fall back to zh-CN / AUTO.
  func toAudioLanguagePreferences() -> LanguagePreferences {
    LanguagePreferences(
      targetLang: TargetLanguageCode(rawValue: targetLang.rawValue) ?? .zhCn,
      passthroughLangs: passthroughLangs.compactMap { TargetLanguageCode(rawValue: $0.rawValue) },
      perPostOverride: PerPostOverride(rawValue: perPostOverride.rawValue) ?? .auto)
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

extension Components.Schemas.ClientComplaintItem {
  func toRecord() throws -> ClientComplaintRecord {
    ClientComplaintRecord(
      complaintId: complaintId,
      category: try domainValue(category, as: ComplianceComplaintCategory.self, field: "category"),
      taskId: taskId,
      status: try domainValue(status, as: ComplianceComplaintStatus.self, field: "status"),
      resolutionSummary: resolutionSummary,
      submittedAtEpochMs: Int64(submittedAtEpochMs),
      updatedAtEpochMs: Int64(updatedAtEpochMs))
  }
}

extension Components.Schemas.DataExportRecord {
  func toDomain() throws -> DataExportRecord {
    DataExportRecord(
      exportId: exportId,
      status: try domainValue(status, as: DataExportStatus.self, field: "status"),
      requestedAtEpochMs: Int64(requestedAtEpochMs),
      readyAtEpochMs: readyAtEpochMs.map(Int64.init),
      expiresAtEpochMs: expiresAtEpochMs.map(Int64.init))
  }
}

extension Components.Schemas.UpdateAccountPreferencesRequest {
  /// The PATCH body; `nil` when a code has no contract case (the old wire sent it unchecked).
  init?(
    target: TargetLanguageCode,
    passthrough: [TargetLanguageCode],
    perPostOverride: PerPostOverride,
    director: DirectorPreferences
  ) {
    guard
      let targetLang = Components.Schemas.TargetLanguageCode(rawValue: target.rawValue),
      let override = Components.Schemas.PerPostOverride(rawValue: perPostOverride.rawValue),
      let style = Components.Schemas.PlaybackStyle(rawValue: director.mode.rawValue),
      let density = Components.Schemas.DensityTier(rawValue: director.densityTier.rawValue)
    else { return nil }
    self.init(
      languagePrefs: .init(
        targetLang: targetLang,
        passthroughLangs: passthrough.compactMap {
          Components.Schemas.TargetLanguageCode(rawValue: $0.rawValue)
        },
        perPostOverride: override),
      directorPrefs: .init(
        playbackStyle: style, densityTier: density, opMustRead: director.isOpMustRead,
        pitfallBoost: director.isPitfallBoostEnabled,
        filterLowInfo: director.shouldFilterLowInfo))
  }
}

extension RegionCode {
  /// Exhaustive: a new region case fails compilation instead of falling back silently.
  var contractValue: Components.Schemas.RegionCode {
    switch self {
    case .cnRegion: .cnRegion
    case .globalRegion: .globalRegion
    }
  }
}

extension Components.Schemas.ClientAuthOutcome {
  func toStoredSession(signInMethod: AccountSignInMethod, accountIdentifier: String?)
    -> StoredBffSession
  {
    StoredBffSession(
      accountId: account.accountId, displayName: account.displayName,
      homeRegion: session.homeRegion.domainValue, tier: account.domainTier,
      accessToken: session.accessToken, hmacSigningKey: session.hmacSigningKey,
      signInMethod: signInMethod, accountIdentifier: accountIdentifier,
      remainingMc: max(0, account.remainingMc), supportCode: account.supportCode)
  }
}

extension Components.Schemas.RegionCode {
  var domainValue: RegionCode {
    switch self {
    case .cnRegion: .cnRegion
    case .globalRegion: .globalRegion
    }
  }
}

extension ClientDiagnosticPayload {
  /// `nil` when a stored event carries a value the contract no longer accepts; such events are
  /// dropped from the upload, as the server would reject the whole batch.
  var contractEvent: Components.Schemas.ClientDiagnosticEventItem? {
    guard let contractKind = Components.Schemas.DiagnosticEventKind(rawValue: kind.rawValue)
    else { return nil }
    return Components.Schemas.ClientDiagnosticEventItem(
      eventId: eventId, kind: contractKind, occurredAtEpochMs: Int(occurredAtEpochMs),
      resultCode: resultCode, siteRuleId: siteRuleId, durationMs: durationMs,
      foreground: foreground, ephemeralTaskId: ephemeralTaskId, unitSeq: unitSeq,
      progressBucketPct: progressBucketPct.flatMap {
        Components.Schemas.ClientDiagnosticEventItem.ProgressBucketPctPayload(rawValue: $0)
      },
      playbackSource: playbackSource.flatMap {
        Components.Schemas.ClientDiagnosticEventItem.PlaybackSourcePayload(rawValue: $0)
      })
  }
}
