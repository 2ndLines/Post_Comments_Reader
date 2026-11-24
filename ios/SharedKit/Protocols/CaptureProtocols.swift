import Foundation

public enum LinkOrigin: String, Sendable, Equatable {
  case pasteButton = "PASTE_BUTTON"
  case scan = "SCAN"
  case shareHandoff = "SHARE_HANDOFF"
}

public enum LinkRejection: Error, Sendable, Equatable {
  case notSignedIn
  case invalidLink
  case blockedAddress
}

public enum CaptureFailureReason: String, Sendable, Equatable {
  case fetchFailed = "FETCH_FAILED"
  case unsupportedSource = "UNSUPPORTED_SOURCE"
  case siteLoginRejected = "SITE_LOGIN_REJECTED"
}

public enum PostCaptureStatus: Sendable, Equatable {
  case queued
  case fetching
  case awaitingSiteLogin(domain: String)
  /// Needs a web engine, which only runs in the foreground; resumes automatically on return.
  case awaitingForegroundCapture(domain: String)
  case ready(postId: String)
  case failed(CaptureFailureReason)

  public var isTerminal: Bool {
    switch self {
    case .ready, .failed: return true
    case .queued, .fetching, .awaitingSiteLogin, .awaitingForegroundCapture: return false
    }
  }

  public var needsUserAction: Bool {
    if case .awaitingSiteLogin = self { return true }
    return false
  }
}

public struct PostCaptureEntry: Sendable, Equatable, Identifiable {
  public let id: String
  public let sourceDomain: String
  public let title: String?
  public let status: PostCaptureStatus

  public init(id: String, sourceDomain: String, title: String?, status: PostCaptureStatus) {
    self.id = id
    self.sourceDomain = sourceDomain
    self.title = title
    self.status = status
  }
}

/// A link shared before sign-in; kept in memory only and dropped if sign-in is abandoned.
public struct PendingShareIntent: Sendable, Equatable, CustomStringConvertible,
  CustomDebugStringConvertible
{
  public let url: URL
  public let receivedAtEpochMs: Int64

  public init(url: URL, receivedAtEpochMs: Int64) {
    self.url = url
    self.receivedAtEpochMs = receivedAtEpochMs
  }

  /// Never prints the link: logs must not carry original URLs.
  public var description: String { "PendingShareIntent(<redacted>)" }
  public var debugDescription: String { description }

  public func isExpired(nowEpochMs: Int64, timeToLiveSec: Int) -> Bool {
    nowEpochMs - receivedAtEpochMs >= Int64(timeToLiveSec) * 1_000
  }
}

public struct CapturePrefetchConfig: Sendable, Equatable {
  public let prefetchPostCount: Int
  public let commentLimitPerPost: Int

  public init(prefetchPostCount: Int, commentLimitPerPost: Int) {
    self.prefetchPostCount = max(1, prefetchPostCount)
    self.commentLimitPerPost = max(1, commentLimitPerPost)
  }
}

public protocol PostCapturing: Sendable {
  func submitLink(_ url: URL, origin: LinkOrigin) async throws(LinkRejection) -> PostCaptureEntry
  func currentCaptures() async -> [PostCaptureEntry]
  func captureUpdates() -> AsyncStream<[PostCaptureEntry]>
  func resumeAfterSiteLogin(domain: String) async
  func abandon(captureId: String) async
  func setForegroundScreenActive(_ isActive: Bool) async
  func setBackgroundAudioPlaybackActive(_ isActive: Bool) async
  func handleDidEnterBackground() async
  func updatePrefetchConfig(_ config: CapturePrefetchConfig) async
  func ingestSharedInboxEnvelopes() async -> [PostCaptureEntry]
}

extension PostCapturing {
  public func updatePrefetchConfig(_ config: CapturePrefetchConfig) async {}
  public func ingestSharedInboxEnvelopes() async -> [PostCaptureEntry] { [] }
}

public protocol PendingShareIntentHandling: Sendable {
  func holdUntilSignedIn(_ intent: PendingShareIntent) async
  func resolveAfterSignIn(nowEpochMs: Int64) async -> PendingShareIntent?
  func discard() async
}
