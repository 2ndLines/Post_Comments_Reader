import Foundation
import SharedKit

enum PostMenuAction: CaseIterable, Equatable {
  case addToPlaylist, playNext, viewOriginal, playNow, delete

  /// Menu entries depend on where the post is shown; only favourites can delete.
  static func actions(in tab: HomeFeedTab) -> [PostMenuAction] {
    switch tab {
    case .recommended: return [.playNow, .playNext, .addToPlaylist, .viewOriginal]
    case .favorites: return [.playNow, .playNext, .addToPlaylist, .viewOriginal, .delete]
    }
  }
}

/// Starts playback of a post's script; carries only the post id, never edited text.
protocol PostPlaybackStarting: Sendable {
  func startPlayback(postId: String) async
}

/// Reserves cloud synthesis quota. Sample posts are pre-generated and must never reach this.
protocol QuotaReserving: Sendable {
  func reserveQuota(forPostId postId: String) async
}

/// Development data until the real library service is wired.
actor StubPostLibrary: PostLibraryProviding {
  private var favorites: [PostCardModel]
  private let recommended: [PostCardModel]

  init(
    recommended: [PostCardModel] = StubPostLibrary.defaultRecommended,
    favorites: [PostCardModel] = []
  ) {
    self.recommended = recommended
    self.favorites = favorites
  }

  func posts(in tab: HomeFeedTab) async -> [PostCardModel] {
    tab == .recommended ? recommended : favorites
  }

  func search(query: String) async -> [PostCardModel] {
    (recommended + favorites).filter { $0.title.contains(query) }
  }

  nonisolated func libraryUpdates() -> AsyncStream<Void> { AsyncStream { $0.finish() } }

  func setFavorite(postId: String, isFavorite: Bool) async throws(StorageSecurityError) {}

  func deleteFavorite(postId: String) async throws(StorageSecurityError) {
    favorites.removeAll { $0.postId == postId }
  }

  static let defaultRecommended = [
    PostCardModel(
      postId: "sample-1", title: "欢迎试听：一条样帖", sourceDomain: "sample.local",
      excerpt: "这是一条预置样帖，用来体验原帖与评论分角色朗读的效果。", mediaKind: .none, isSample: true,
      isFavorite: false),
    PostCardModel(
      postId: "demo-1", title: "降噪耳机通透模式下听长内容，怎么避免漏听站名", sourceDomain: "v2ex.com",
      excerpt: "最近通勤时发现一个问题：开着通透模式听长内容，经常听漏站名。", mediaKind: .image,
      isSample: false, isFavorite: false),
  ]
}

struct StubPostPlayback: PostPlaybackStarting, QuotaReserving {
  func startPlayback(postId: String) async {}
  func reserveQuota(forPostId postId: String) async {}
}

actor StubPlaybackQueue: PlaybackQueueManaging {
  func queue() async -> [PostCardModel] { [] }
  nonisolated func queueUpdates() -> AsyncStream<[PostCardModel]> { AsyncStream { $0.finish() } }
  func appendToQueue(postId: String) async {}
  func insertNext(postId: String) async {}
  func removeFromQueue(postId: String) async {}
  func moveInQueue(postId: String, toIndex: Int) async {}
}
