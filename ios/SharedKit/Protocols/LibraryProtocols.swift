import Foundation

public enum HomeFeedTab: String, Sendable, Equatable, CaseIterable {
  case recommended = "RECOMMENDED"
  case favorites = "FAVORITES"
}

/// Card media shown on a post; distinct from `MediaOnlyType`, which marks image-only comments.
public enum PostMediaKind: String, Sendable, Equatable {
  case none = "NONE"
  case image = "IMAGE"
  case video = "VIDEO"
}

/// Card data only; platform popularity counters and rankings are deliberately absent.
public struct PostCardModel: Sendable, Equatable, Identifiable {
  public let postId: String
  public let title: String
  public let sourceDomain: String
  public let excerpt: String?
  public let mediaKind: PostMediaKind
  public let isSample: Bool
  public let isFavorite: Bool
  public var id: String { postId }

  public init(
    postId: String, title: String, sourceDomain: String, excerpt: String?,
    mediaKind: PostMediaKind, isSample: Bool, isFavorite: Bool
  ) {
    self.postId = postId
    self.title = title
    self.sourceDomain = sourceDomain
    self.excerpt = excerpt
    self.mediaKind = mediaKind
    self.isSample = isSample
    self.isFavorite = isFavorite
  }
}

public protocol PostLibraryProviding: Sendable {
  /// `.recommended` lists the preset sample post first, then other recommended posts.
  func posts(in tab: HomeFeedTab) async -> [PostCardModel]
  func search(query: String) async -> [PostCardModel]
  func libraryUpdates() -> AsyncStream<Void>
  func setFavorite(postId: String, isFavorite: Bool) async throws(StorageSecurityError)
  func deleteFavorite(postId: String) async throws(StorageSecurityError)
}

public protocol PlaybackQueueManaging: Sendable {
  func queue() async -> [PostCardModel]
  func queueUpdates() -> AsyncStream<[PostCardModel]>
  func appendToQueue(postId: String) async
  func insertNext(postId: String) async
  func removeFromQueue(postId: String) async
  func moveInQueue(postId: String, toIndex: Int) async
}

public enum AppNoticeKind: String, Sendable, Equatable {
  case siteLoginExpired = "SITE_LOGIN_EXPIRED"
  case postReady = "POST_READY"
  case quotaLow = "QUOTA_LOW"
  case quotaExhausted = "QUOTA_EXHAUSTED"
}

public struct AppNotice: Sendable, Equatable, Identifiable {
  public let id: String
  public let kind: AppNoticeKind
  public let relatedDomain: String?
  public let createdAtEpochMs: Int64
  public let isRead: Bool

  public init(
    id: String, kind: AppNoticeKind, relatedDomain: String?, createdAtEpochMs: Int64, isRead: Bool
  ) {
    self.id = id
    self.kind = kind
    self.relatedDomain = relatedDomain
    self.createdAtEpochMs = createdAtEpochMs
    self.isRead = isRead
  }
}

public protocol AppNoticeProviding: Sendable {
  func notices() async -> [AppNotice]
  func noticeUpdates() -> AsyncStream<[AppNotice]>
  func markRead(noticeId: String) async
}
