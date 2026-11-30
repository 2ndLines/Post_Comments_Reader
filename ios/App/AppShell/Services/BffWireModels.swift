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
