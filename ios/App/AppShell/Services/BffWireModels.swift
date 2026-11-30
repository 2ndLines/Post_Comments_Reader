import Foundation
import SharedKit
import StoreKit

/// Supplies the active App Store storefront country code for regional auth checks (IOS-AUTH-04 / U14).
protocol StorefrontReading: Sendable {
  func currentCountryCode() async -> String?
}

struct StoreKitStorefrontReader: StorefrontReading {
  func currentCountryCode() async -> String? {
    Self.normalize(await Storefront.current?.countryCode)
  }

  static func normalize(_ raw: String?) -> String? {
    guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased(),
      (2...3).contains(trimmed.count),
      trimmed.allSatisfy({ $0.isASCII && $0.isLetter })
    else { return nil }
    return trimmed
  }
}

enum BffSignInFailureMapper {
  static func bearerHeaders(token: String, region: RegionCode) -> [String: String] {
    [
      "Authorization": "Bearer \(token)", "X-Region-Code": region.rawValue,
      "Content-Type": "application/json", "Accept": "application/json",
    ]
  }

  static func map(statusCode: Int, errorCode code: String) -> SignInFailure {
    if statusCode == 403 && code == ConvergedErrorCode.regionMismatch.rawValue {
      return .regionMismatch
    }
    if statusCode == 404 || statusCode == 405 { return .endpointMismatch }
    if statusCode == 429 || code.contains("RATE_LIMIT") || code.contains("TOO_MANY") {
      return .tooManyRequests
    }
    if code == "INVALID_EMAIL" { return .invalidEmail }
    if code.contains("EXPIRED") { return .codeExpired }
    if code.contains("INVALID_EMAIL_CODE") || code.contains("CODE_MISMATCH") { return .invalidCode }
    return statusCode >= 500 ? .serviceUnavailable : .rejected
  }
}

struct BffSendEmailCodeRequest: Encodable, Sendable {
  let email: String
  let homeRegion: RegionCode
  var storefrontCountryCode: String?

  enum CodingKeys: String, CodingKey {
    case email
    case homeRegion = "home_region"
    case storefrontCountryCode = "storefront_country_code"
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
  var storefrontCountryCode: String?

  enum CodingKeys: String, CodingKey {
    case email
    case code
    case homeRegion = "home_region"
    case storefrontCountryCode = "storefront_country_code"
  }
}

struct BffAppleSignInRequest: Encodable, Sendable {
  let identityToken: String
  let authorizationCode: String
  let homeRegion: RegionCode
  var storefrontCountryCode: String?

  enum CodingKeys: String, CodingKey {
    case identityToken = "identity_token"
    case authorizationCode = "authorization_code"
    case homeRegion = "home_region"
    case storefrontCountryCode = "storefront_country_code"
  }
}

struct BffAccountSummaryWire: Decodable, Sendable {
  let accountId: String
  let displayName: String
  let homeRegion: RegionCode
  let tier: SubscriptionTier
  let supportCode: String?
  let remainingMc: Int
  let grantedMc: Int

  enum CodingKeys: String, CodingKey {
    case accountId = "account_id"
    case displayName = "display_name"
    case homeRegion = "home_region"
    case tier
    case supportCode = "support_code"
    case remainingMc = "remaining_mc"
    case grantedMc = "granted_mc"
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
      accountId: account.accountId, displayName: account.displayName,
      homeRegion: session.homeRegion, tier: account.tier, accessToken: session.accessToken,
      hmacSigningKey: session.hmacSigningKey, signInMethod: signInMethod,
      accountIdentifier: accountIdentifier, remainingMc: max(0, account.remainingMc),
      supportCode: account.supportCode)
  }
}

#if DEBUG
  struct BffPasswordLoginRequest: Encodable, Sendable {
    let email: String
    let password: String
  }
#endif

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
