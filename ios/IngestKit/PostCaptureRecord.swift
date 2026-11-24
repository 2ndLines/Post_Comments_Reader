import Foundation
import ShareExtensionCore
import SharedKit

struct CaptureRecord: Sendable, Equatable {
  let id: String
  let url: URL
  let origin: LinkOrigin
  let sourceDomain: String
  var title: String?
  var status: PostCaptureStatus

  var entry: PostCaptureEntry {
    PostCaptureEntry(id: id, sourceDomain: sourceDomain, title: title, status: status)
  }
}

enum PostCaptureMapper {
  static func mapLinkRejection(_ error: Error) -> LinkRejection {
    guard let securityError = error as? OutboundSecurityError else {
      return .invalidLink
    }
    switch securityError {
    case .invalidURL, .disallowedScheme, .disallowedPort, .userInfoNotAllowed, .emptyOrInvalidHost:
      return .invalidLink
    case .dnsResolutionFailed, .blockedNonPublicAddress, .redirectLimitExceeded,
      .responseSizeLimitExceeded, .requestTimedOut, .transportFailure:
      return .blockedAddress
    }
  }

  static func extractDisplayTitle(from post: CanonicalPost) -> String {
    let body = post.units.first(where: { $0.unitKind == .postBody })?.cleanText ?? ""
    let trimmed = body.trimmingCharacters(in: .whitespacesAndNewlines)
    if trimmed.isEmpty {
      return post.sourceDomain
    }
    let firstLine = trimmed.split(whereSeparator: \.isNewline).first.map(String.init) ?? trimmed
    return String(firstLine.prefix(64))
  }

  static func decodeHTML(_ body: Data) -> String? {
    String(data: body, encoding: .utf8) ?? String(data: body, encoding: .isoLatin1)
  }

  static func makeUpdatedConfig(
    base: IngestionRuntimeConfig,
    prefetch: CapturePrefetchConfig
  ) -> IngestionRuntimeConfig {
    IngestionRuntimeConfig(
      nPrePosts: prefetch.prefetchPostCount,
      cBatchComments: prefetch.commentLimitPerPost,
      nRedirMax: base.nRedirMax,
      bMaxBytes: base.bMaxBytes,
      tauLineage: base.tauLineage,
      extGrabTimeoutMs: base.extGrabTimeoutMs,
      extRamMaxBytes: base.extRamMaxBytes,
      bgRamMaxBytes: base.bgRamMaxBytes
    )
  }
}
