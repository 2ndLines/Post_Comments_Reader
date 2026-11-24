import Foundation
import SharedKit

enum PostMenuAction: CaseIterable, Equatable {
  case addToPlaylist, playNext, viewOriginal, playNow, delete

  /// Menu entries depend on where the post is shown; only favourites can delete.
  static func actions(in tab: HomeFeedTab) -> [PostMenuAction] {
    switch tab {
    case .recommended: return [.addToPlaylist, .playNext, .viewOriginal, .playNow]
    case .favorites: return [.addToPlaylist, .playNext, .viewOriginal, .playNow, .delete]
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
    let needle = query.lowercased()
    return (recommended + favorites).filter {
      $0.title.lowercased().contains(needle)
        || PlatformName.display(for: $0.sourceDomain).lowercased().contains(needle)
    }
  }

  nonisolated func libraryUpdates() -> AsyncStream<Void> { AsyncStream { $0.finish() } }

  func setFavorite(postId: String, isFavorite: Bool) async throws(StorageSecurityError) {}

  func deleteFavorite(postId: String) async throws(StorageSecurityError) {
    favorites.removeAll { $0.postId == postId }
  }

  /// Sample posts ported from the frozen prototype's fixtures (text shown for a Chinese listener).
  static let defaultRecommended = [
    PostCardModel(
      postId: "post-sample-en-sqlite", title: "SQLite WAL 并发写瓶颈与移动端跨进程文件锁崩溃实测",
      sourceDomain: "news.ycombinator.com",
      excerpt: "iOS 挂起期间持有未释放的 SQLite 文件描述符，扩展进程共享容器时会被系统直接终止；建议用不可变临时文件加原子重命名替代跨进程开库。",
      mediaKind: .image, isSample: true, isFavorite: false),
    PostCardModel(
      postId: "post-rec-hn-sqlite-backup", title: "在手机上做增量备份：Litestream 风格的 WAL 复制是否值得",
      sourceDomain: "news.ycombinator.com",
      excerpt: "把 WAL 帧流式写到对象存储可以按时间点恢复，但在手机上的耗电代价仍有争议。",
      mediaKind: .image, isSample: false, isFavorite: false),
    PostCardModel(
      postId: "post-rec-v2ex-earbuds", title: "降噪耳机通透模式下听长内容，大家怎么避免漏听站名",
      sourceDomain: "v2ex.com",
      excerpt: "通透模式加人声增强能兼顾，但音量要压低一档，不然报站还是会被盖住。",
      mediaKind: .none, isSample: false, isFavorite: false),
    PostCardModel(
      postId: "post-rec-lobsters-rust-audio", title: "用 Rust 写实时音频回调：为什么不能在回调里分配内存",
      sourceDomain: "lobste.rs",
      excerpt: "音频回调里的任何内存分配都可能卡在锁上，错过一次截止时间就是一声爆音。",
      mediaKind: .video, isSample: false, isFavorite: false),
  ]

  /// Starred posts shown in 收藏 (also in the playlist).
  static let defaultFavorites = [
    PostCardModel(
      postId: "post-zh-commute-headphone", title: "通勤步行听长帖时，多角色声线区分与硬件盲操体验复盘",
      sourceDomain: "v2ex.com",
      excerpt: "把长帖转成多声线音频后，同语种必须零改写保留原话，耳机双击切章和盲操手感要一并验证。",
      mediaKind: .image, isSample: false, isFavorite: true),
    PostCardModel(
      postId: "post-tier3-georgian-archive", title: "格鲁吉亚语编译器社区关于嵌入式零拷贝缓冲区的实测贴",
      sourceDomain: "forum.rust-ge.org",
      excerpt: "实测微控制器在 DMA 传输路径启用零拷贝环形缓冲区后，高并发串口采集的中断延迟显著降低。",
      mediaKind: .video, isSample: false, isFavorite: true),
    PostCardModel(
      postId: "post-private-member-thread", title: "需站点登录可见的自建家庭存储功耗与静音改造清单",
      sourceDomain: "linux.do",
      excerpt: "机柜移至书房角落并更换低转速风扇与固态系统盘后，整机待机功耗与噪音明显下降。",
      mediaKind: .image, isSample: false, isFavorite: true),
  ]

  static let catalog = defaultRecommended + defaultFavorites
}

struct StubPostPlayback: PostPlaybackStarting, QuotaReserving {
  func startPlayback(postId: String) async {}
  func reserveQuota(forPostId postId: String) async {}
}
