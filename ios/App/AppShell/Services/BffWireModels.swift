import Foundation
import SharedKit

struct BffSendEmailCodeRequest: Encodable, Sendable {
  let email: String
  let homeRegion: RegionCode

  enum CodingKeys: String, CodingKey {
    case email
    case homeRegion = "home_region"
  }
}

struct BffSendEmailCodeResponse: Decodable, Sendable {
  let resendCooldownSec: Int
  let issuedAtEpochMs: Int64
  let devPreviewCode: String?

  enum CodingKeys: String, CodingKey {
    case resendCooldownSec = "resend_cooldown_sec"
    case issuedAtEpochMs = "issued_at_epoch_ms"
    case devPreviewCode = "dev_preview_code"
  }
}

struct BffVerifyEmailCodeRequest: Encodable, Sendable {
  let email: String
  let code: String
  let homeRegion: RegionCode

  enum CodingKeys: String, CodingKey {
    case email
    case code
    case homeRegion = "home_region"
  }
}

struct BffAppleSignInRequest: Encodable, Sendable {
  let identityToken: String
  let authorizationCode: String
  let homeRegion: RegionCode

  enum CodingKeys: String, CodingKey {
    case identityToken = "identity_token"
    case authorizationCode = "authorization_code"
    case homeRegion = "home_region"
  }
}

struct BffAccountSummaryWire: Decodable, Sendable {
  let accountId: String
  let displayName: String
  let homeRegion: RegionCode
  let tier: SubscriptionTier
  let remainingQuotaMs: Int

  enum CodingKeys: String, CodingKey {
    case accountId = "account_id"
    case displayName = "display_name"
    case homeRegion = "home_region"
    case tier
    case remainingQuotaMs = "remaining_quota_ms"
  }
}

struct BffSessionCredentialsWire: Decodable, Sendable {
  let accessToken: String
  let homeRegion: RegionCode
  let hmacSigningKey: String

  enum CodingKeys: String, CodingKey {
    case accessToken = "access_token"
    case homeRegion = "home_region"
    case hmacSigningKey = "hmac_signing_key"
  }
}

struct BffAuthOutcomeWire: Decodable, Sendable {
  let account: BffAccountSummaryWire
  let session: BffSessionCredentialsWire

  func toStoredSession(
    signInMethod: AccountSignInMethod = .email,
    accountIdentifier: String? = nil
  ) -> StoredBffSession {
    StoredBffSession(
      accountId: account.accountId,
      displayName: account.displayName,
      homeRegion: session.homeRegion,
      tier: account.tier,
      accessToken: session.accessToken,
      hmacSigningKey: session.hmacSigningKey,
      signInMethod: signInMethod,
      accountIdentifier: accountIdentifier
    )
  }
}

#if DEBUG
  struct BffPasswordLoginRequest: Encodable, Sendable {
    let email: String
    let password: String
  }

  struct BffUserPublicViewWire: Decodable, Sendable {
    let accountId: String
    let username: String
    let homeRegion: RegionCode
    let subscriptionTier: SubscriptionTier

    enum CodingKeys: String, CodingKey {
      case accountId = "account_id"
      case username
      case homeRegion = "home_region"
      case subscriptionTier = "subscription_tier"
    }
  }

  struct BffPasswordLoginOutcomeWire: Decodable, Sendable {
    let user: BffUserPublicViewWire
    let session: BffSessionCredentialsWire

    func toStoredSession(accountIdentifier: String? = nil) -> StoredBffSession {
      StoredBffSession(
        accountId: user.accountId,
        displayName: user.username,
        homeRegion: session.homeRegion,
        tier: user.subscriptionTier,
        accessToken: session.accessToken,
        hmacSigningKey: session.hmacSigningKey,
        signInMethod: .email,
        accountIdentifier: accountIdentifier
      )
    }
  }
#endif

struct BffAccountMeWire: Decodable, Sendable {
  let account: BffAccountSummaryWire
}

struct BffErrorWire: Decodable, Sendable {
  let errorCode: String
  let message: String?
  let traceId: String?

  enum CodingKeys: String, CodingKey {
    case errorCode = "error_code"
    case message
    case traceId = "trace_id"
  }
}

struct BffRecommendedFeedResponseWire: Decodable, Sendable {
  let items: [BffRecommendedFeedItemWire]
}

struct BffRecommendedFeedItemWire: Decodable, Sendable {
  let postId: String
  let title: String
  let sourceDomain: String
  let sourceUrl: String
  let excerpt: String
  let mediaKind: PostMediaKind
  let isSample: Bool
  let isFavorite: Bool

  enum CodingKeys: String, CodingKey {
    case postId = "post_id"
    case title
    case sourceDomain = "source_domain"
    case sourceUrl = "source_url"
    case excerpt
    case mediaKind = "media_kind"
    case isSample = "is_sample"
    case isFavorite = "is_favorite"
  }

  func toPostCardModel(isFavoriteOverride: Bool) -> PostCardModel {
    PostCardModel(
      postId: postId,
      title: title,
      sourceDomain: sourceDomain,
      sourceUrl: URL(string: sourceUrl),
      excerpt: excerpt,
      mediaKind: mediaKind,
      isSample: isSample,
      isFavorite: isFavoriteOverride || isFavorite
    )
  }
}

struct BffCanonicalPostWire: Decodable, Sendable {
  let postId: String
  let sourceUrl: String
  let sourceDomain: String
  let clientCacheDomain: CacheDomain
  let detectedSourceLang: String?
  let videoChapter: VideoChapterWire
  let units: [CanonicalUnitWire]

  enum CodingKeys: String, CodingKey {
    case postId = "post_id"
    case sourceUrl = "source_url"
    case sourceDomain = "source_domain"
    case clientCacheDomain = "client_cache_domain"
    case detectedSourceLang = "detected_source_lang"
    case videoChapter = "video_chapter"
    case units
  }

  func toCanonicalPost() -> CanonicalPost {
    let mappedUnits = units.map { unit in
      CanonicalUnit(
        verifiedUnitId: unit.unitId,
        unitKind: unit.unitKind,
        authorId: unit.authorId,
        isAnonymous: unit.isAnonymous,
        parentId: unit.parentId,
        lineageDegraded: unit.lineageDegraded,
        mediaOnlyType: unit.mediaOnlyType,
        upvotes: unit.upvotes,
        publishedOffsetHours: unit.publishedOffsetHours,
        cleanText: unit.cleanText,
        textSha256: unit.textSha256
      )
    }
    return CanonicalPost(
      postId: postId,
      sourceUrl: sourceUrl,
      sourceDomain: sourceDomain,
      clientCacheDomain: clientCacheDomain,
      detectedSourceLang: detectedSourceLang,
      videoChapter: VideoChapterDescriptor(
        hasVideo: videoChapter.hasVideo,
        videoChapterMode: videoChapter.videoChapterMode,
        detectedAudioLang: videoChapter.detectedAudioLang
      ),
      units: mappedUnits
    )
  }
}
