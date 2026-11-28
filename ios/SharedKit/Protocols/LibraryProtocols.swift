import Foundation

public enum HomeFeedTab: String, Sendable, Equatable, CaseIterable {
  case recommended = "RECOMMENDED"
  case favorites = "FAVORITES"
}

/// Card media shown on a post; distinct from `MediaOnlyType`, which marks image-only comments.
public enum PostMediaKind: String, Codable, Sendable, Equatable {
  case none = "NONE"
  case image = "IMAGE"
  case video = "VIDEO"
}

/// Card data only; platform popularity counters and rankings are deliberately absent.
public struct PostCardModel: Codable, Sendable, Equatable, Identifiable {
  public let postId: String
  public let title: String
  public let sourceDomain: String
  public let sourceUrl: URL?
  public let excerpt: String?
  public let mediaKind: PostMediaKind
  public let thumbnailUrl: URL?
  public let mediaCount: Int
  public let estimatedDurationSec: Int?
  public let requiresSiteLogin: Bool
  public let isSample: Bool
  public let isFavorite: Bool
  public var id: String { postId }

  public init(
    postId: String,
    title: String,
    sourceDomain: String,
    sourceUrl: URL? = nil,
    excerpt: String?,
    mediaKind: PostMediaKind,
    thumbnailUrl: URL? = nil,
    mediaCount: Int = 0,
    estimatedDurationSec: Int? = nil,
    requiresSiteLogin: Bool = false,
    isSample: Bool,
    isFavorite: Bool
  ) {
    self.postId = postId
    self.title = title
    self.sourceDomain = sourceDomain
    self.sourceUrl = sourceUrl
    self.excerpt = excerpt
    self.mediaKind = mediaKind
    self.thumbnailUrl = thumbnailUrl
    self.mediaCount = max(0, mediaCount)
    self.estimatedDurationSec = estimatedDurationSec.map { max(0, $0) }
    self.requiresSiteLogin = requiresSiteLogin
    self.isSample = isSample
    self.isFavorite = isFavorite
  }
}

public protocol PostLibraryProviding: Sendable {
  /// `.recommended` lists the preset sample post first, then other recommended posts.
  func posts(in tab: HomeFeedTab) async -> [PostCardModel]
  func search(query: String) async -> [PostCardModel]
  func card(forPostId postId: String) async -> PostCardModel?
  func libraryUpdates() -> AsyncStream<Void>
  func setFavorite(postId: String, isFavorite: Bool) async throws(StorageSecurityError)
  func deleteFavorite(postId: String) async throws(StorageSecurityError)
}

extension PostLibraryProviding {
  public func card(forPostId postId: String) async -> PostCardModel? {
    for tab in HomeFeedTab.allCases {
      if let found = await posts(in: tab).first(where: { $0.postId == postId }) {
        return found
      }
    }
    return nil
  }
}

public protocol PlaybackQueueManaging: Sendable {
  func queue() async -> [PostCardModel]
  func queueUpdates() -> AsyncStream<[PostCardModel]>
  func appendToQueue(postId: String) async
  func insertNext(postId: String) async
  func removeFromQueue(postId: String) async
  func moveInQueue(postId: String, toIndex: Int) async
}

extension PlaybackQueueManaging {
  /// Inserts `postId` at the current playing position (or index 0 when nothing is playing),
  /// shifting `currentPostId` immediately after it so its breakpoint can resume next.
  public func insertAsCurrentAndShift(postId: String, currentPostId: String? = nil) async {
    await insertNext(postId: postId)
    guard let currentPostId, currentPostId != postId else { return }
    let items = await queue()
    guard let currentIndex = items.firstIndex(where: { $0.postId == currentPostId }),
      currentIndex > 1
    else { return }
    await moveInQueue(postId: postId, toIndex: currentIndex - 1)
  }

  /// Inserts `postId` immediately after `currentPostId`, or at index 0 when nothing is playing.
  public func insertAfterCurrent(postId: String, currentPostId: String? = nil) async {
    await insertNext(postId: postId)
    guard let currentPostId, currentPostId != postId else { return }
    let items = await queue()
    guard let currentIndex = items.firstIndex(where: { $0.postId == currentPostId }) else {
      return
    }
    await moveInQueue(postId: postId, toIndex: currentIndex)
  }
}

public enum AppNoticeKind: String, Codable, Sendable, Equatable {
  case siteLoginExpired = "SITE_LOGIN_EXPIRED"
  case postReady = "POST_READY"
  case quotaLow = "QUOTA_LOW"
  case quotaExhausted = "QUOTA_EXHAUSTED"
}

public struct AppNotice: Codable, Sendable, Equatable, Identifiable {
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

/// Strictly device-local pointer to the current/last played post and 1-based subtitle number.
/// Playback state (playing/paused) is never cached; never uploaded to cloud services.
public struct PlaybackPositionRecord: Codable, Sendable, Equatable {
  public let postId: String
  public let subtitleUnitId: String?
  public let subtitleNumber: Int

  public init(postId: String, subtitleUnitId: String? = nil, subtitleNumber: Int) {
    self.postId = postId
    self.subtitleUnitId = subtitleUnitId
    self.subtitleNumber = max(1, subtitleNumber)
  }
}

/// Local-only persistence interface for the current played post and subtitle number.
public protocol PlaybackPositionPersisting: Sendable {
  func saveCurrentPlayback(_ record: PlaybackPositionRecord) async
  func loadCurrentPlayback() async -> PlaybackPositionRecord?
  func clearCurrentPlayback() async
}
