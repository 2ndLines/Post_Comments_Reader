import Foundation
import SharedKit

/// Central fault classifier mapping transport, HTTP, audio engine, and storage errors into
/// consistent categories so backend outages are never misreported as device offline.
enum AppFaultClassifier {
  private static let offlineUrlCodes: Set<URLError.Code> = [
    .notConnectedToInternet,
    .networkConnectionLost,
    .dataNotAllowed,
    .internationalRoamingOff,
    .callIsActive,
  ]

  private static let securityUrlCodes: Set<URLError.Code> = [
    .secureConnectionFailed,
    .serverCertificateHasBadDate,
    .serverCertificateUntrusted,
    .serverCertificateHasUnknownRoot,
    .serverCertificateNotYetValid,
    .clientCertificateRejected,
    .clientCertificateRequired,
    .appTransportSecurityRequiresSecureConnection,
  ]

  static func classify(error: Error, isNetworkConnected: Bool = true) -> AppFault {
    if let urlError = error as? URLError {
      return classifyURLError(urlError, isNetworkConnected: isNetworkConnected)
    }
    if let audioError = error as? AudioEngineError {
      return classifyAudioEngineError(audioError)
    }
    if let storageError = error as? StorageSecurityError {
      return classifyStorageError(storageError)
    }
    let nsError = error as NSError
    if nsError.domain == NSURLErrorDomain {
      let mapped = URLError(URLError.Code(rawValue: nsError.code))
      return classifyURLError(mapped, isNetworkConnected: isNetworkConnected)
    }
    if !isNetworkConnected {
      return AppFault(
        category: .offline,
        errorCode: "DEVICE_OFFLINE",
        userMessage: String(appLocalized: "网络不可用，请检查网络后重试")
      )
    }
    return AppFault(
      category: .serviceUnavailable,
      errorCode: "TRANSPORT_ERROR_\(nsError.code)",
      userMessage: String(appLocalized: "服务暂时不可用，请稍后重试")
    )
  }

  static func classifyURLError(_ urlError: URLError, isNetworkConnected: Bool) -> AppFault {
    let codeLabel = "URL_ERR_\(urlError.code.rawValue)"
    if securityUrlCodes.contains(urlError.code) {
      return AppFault(
        category: .securityCheckFailed,
        errorCode: codeLabel,
        userMessage: String(appLocalized: "安全连接校验失败，请检查系统时间或网络代理")
      )
    }
    if offlineUrlCodes.contains(urlError.code) || !isNetworkConnected {
      return AppFault(
        category: .offline,
        errorCode: codeLabel,
        userMessage: String(appLocalized: "网络不可用，请检查网络后重试")
      )
    }
    return AppFault(
      category: .serviceUnavailable,
      errorCode: codeLabel,
      userMessage: String(appLocalized: "服务暂时不可用，请稍后重试")
    )
  }

  static func classifyHttpStatus(
    _ statusCode: Int,
    errorCode: String,
    traceId: String? = nil
  ) -> AppFault {
    let normalizedCode = errorCode.isEmpty ? "HTTP_\(statusCode)" : errorCode
    let mapped: (category: AppFaultCategory, key: String.LocalizationValue) =
      switch statusCode {
      case 401: (.authExpired, "登录状态已失效，请重新登录")
      case 402, 403: (.entitlementOrQuota, "当前账号权限或配额不足")
      case 404, 405: (.contractOrData, "服务接口版本不匹配，请更新应用或稍后重试")
      case 429: (.rateLimited, "操作太频繁，请稍后再试")
      case 500...599: (.serviceUnavailable, "服务暂时不可用，请稍后重试")
      default: (.contractOrData, "请求参数或响应数据异常，请稍后重试")
      }
    return AppFault(
      category: mapped.category,
      errorCode: normalizedCode,
      httpStatusCode: statusCode,
      traceId: traceId,
      userMessage: String(appLocalized: mapped.key)
    )
  }

  static func classifySignInTransportError(_ error: Error, isNetworkConnected: Bool)
    -> (fault: AppFault, failure: SignInFailure)
  {
    let fault = classify(error: error, isNetworkConnected: isNetworkConnected)
    return (fault, mapFaultToSignInFailure(fault))
  }

  static func mapFaultToSignInFailure(_ fault: AppFault) -> SignInFailure {
    switch fault.category {
    case .offline:
      return .networkUnavailable
    case .securityCheckFailed:
      return .securityCheckFailed
    case .rateLimited:
      return .tooManyRequests
    case .contractOrData:
      if fault.httpStatusCode == 404 || fault.httpStatusCode == 405 {
        return .endpointMismatch
      }
      return .serviceUnavailable
    case .serviceUnavailable, .authExpired, .entitlementOrQuota, .localStorageOrDevice:
      return .serviceUnavailable
    }
  }

  static func classifyAudioEngineError(_ error: AudioEngineError) -> AppFault {
    switch error {
    case .networkDisconnected:
      return fault(.offline, "AUDIO_NETWORK_DISCONNECTED", "网络不可用，请检查网络后重试")
    case .spkiPinningFailed, .regionBindingMismatch:
      return fault(.securityCheckFailed, "AUDIO_SECURITY_CHECK_FAILED", "安全连接校验失败，请检查系统时间或网络代理")
    case .httpError(let statusCode, let errorCode, _, let traceId):
      return classifyHttpStatus(
        statusCode, errorCode: errorCode, traceId: traceId.isEmpty ? nil : traceId)
    case .quotaExhaustedUpgradeRequired, .tierUpgradeRequired:
      return fault(.entitlementOrQuota, "AUDIO_ENTITLEMENT_OR_QUOTA", "当前账号权限或配额不足")
    case .dailyFupExceeded:
      return fault(.rateLimited, "AUDIO_RATE_LIMITED", "操作太频繁，请稍后再试")
    case .streamInterrupted, .audioDownloadFailed:
      return fault(.serviceUnavailable, "AUDIO_SERVICE_INTERRUPTED", "服务暂时不可用，请稍后重试")
    case .integrityViolation, .invalidAudioPayload, .invalidServerResponse:
      return fault(.contractOrData, "AUDIO_INTEGRITY_OR_PAYLOAD", "音频数据校验异常，请稍后重试")
    case .postNotFoundLocally, .offlineTranslationPackUnavailable:
      return fault(.localStorageOrDevice, "AUDIO_LOCAL_RESOURCE_MISSING", "本机缓存或本地资源不可用")
    }
  }

  private static func fault(
    _ category: AppFaultCategory, _ code: String, _ messageKey: String.LocalizationValue
  ) -> AppFault {
    AppFault(category: category, errorCode: code, userMessage: String(appLocalized: messageKey))
  }

  static func classifyStorageError(_ error: StorageSecurityError) -> AppFault {
    AppFault(
      category: .localStorageOrDevice,
      errorCode: "STORAGE_\(String(describing: error).prefix(24))",
      userMessage: String(appLocalized: "本机加密存储异常，请检查设备空间")
    )
  }
}
