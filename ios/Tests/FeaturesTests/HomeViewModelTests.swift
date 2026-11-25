import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

private actor SpyServices: PostPlaybackStarting, QuotaReserving, PlaybackQueueManaging {
  private(set) var reserved: [String] = []
  private(set) var started: [String] = []
  private(set) var appended: [String] = []
  private(set) var inserted: [String] = []
  func reserveQuota(forPostId postId: String) async { reserved.append(postId) }
  func startPlayback(postId: String) async { started.append(postId) }
  func appendToQueue(postId: String) async { appended.append(postId) }
  func insertNext(postId: String) async { inserted.append(postId) }
  func queue() async -> [PostCardModel] { [] }
  nonisolated func queueUpdates() -> AsyncStream<[PostCardModel]> { AsyncStream { $0.finish() } }
  func removeFromQueue(postId: String) async {}
  func moveInQueue(postId: String, toIndex: Int) async {}
}

@MainActor
struct HomeViewModelTests {
  private func card(_ id: String, sample: Bool = false) -> PostCardModel {
    PostCardModel(
      postId: id, title: id, sourceDomain: "x.com", excerpt: "body", mediaKind: .none,
      isSample: sample, isFavorite: false)
  }

  private func makeModel(
    recommended: [PostCardModel], favorites: [PostCardModel] = []
  ) -> (HomeViewModel, SpyServices) {
    let spy = SpyServices()
    let library = StubPostLibrary(recommended: recommended, favorites: favorites)
    return (HomeViewModel(library: library, queue: spy, playback: spy, quota: spy), spy)
  }

  @Test func `Recommended starts with sample and sample playback skips quota`() async {
    let sample = card("s", sample: true)
    let (model, spy) = makeModel(recommended: [sample, card("p")])
    await model.load()
    #expect((model.posts.first?.isSample) == true)
    await model.perform(.playNow, on: sample)
    await model.perform(.playNow, on: card("p"))
    let reserved = await spy.reserved
    let started = await spy.started
    #expect(reserved == ["p"])
    #expect(started == ["s", "p"])
  }

  @Test func `Pull to refresh reloads feed without showing loading state`() async {
    let spy = SpyServices()
    let library = StubPostLibrary(recommended: [card("p")])
    let model = HomeViewModel(library: library, queue: spy, playback: spy, quota: spy)
    await model.select(.favorites)
    #expect(model.posts.isEmpty)
    try? await library.setFavorite(postId: "p", isFavorite: true)
    let refreshing = Task { await model.refresh() }
    #expect(model.phase == .loaded)
    await refreshing.value
    #expect(model.phase == .loaded)
    #expect(model.posts.map(\.postId) == ["p"])
  }

  @Test func `Mini player title survives switching tabs`() async {
    let (model, _) = makeModel(recommended: [card("p")])
    await model.load()
    await model.select(.favorites)
    #expect(model.posts.isEmpty)
    #expect(model.title(forPostId: "p") == "p")
    #expect(model.title(forPostId: nil) == "")
  }

  @Test func `Menu differs by tab and only favorites delete`() async {
    let internalSample = PostCardModel(
      postId: "sample", title: "Sample", sourceDomain: "public.samples.internal", excerpt: "body",
      mediaKind: .none, isSample: true, isFavorite: false)
    let (model, _) = makeModel(recommended: [card("a"), internalSample], favorites: [card("f")])
    await model.load()
    #expect(
      model.menuActions(for: card("a"))
        == [.addToPlaylist, .playNext, .toggleFavorite, .viewOriginal, .playNow])
    #expect(!model.menuActions(for: internalSample).contains(.viewOriginal))
    await model.perform(.toggleFavorite, on: card("a"))
    await model.select(.favorites)
    #expect(model.menuActions(for: card("f")).contains(.delete))
    #expect(model.posts.contains { $0.postId == "a" })
  }

  @Test func `Delete needs confirmation and cancel keeps post`() async {
    let fav = card("f")
    let (model, _) = makeModel(recommended: [], favorites: [fav])
    await model.select(.favorites)
    await model.perform(.delete, on: fav)
    #expect(model.pendingDelete == fav)
    #expect(model.posts.count == 1)
    model.cancelDelete()
    #expect(model.posts.count == 1)
    await model.perform(.delete, on: fav)
    await model.confirmDelete()
    #expect(model.posts.isEmpty)
    #expect(model.isEmpty)
  }

  @Test func `Playing post is added to playlist`() async {
    let post = card("p")
    let (model, spy) = makeModel(recommended: [post])
    await model.load()
    await model.playNow(post)
    let inserted = await spy.inserted
    #expect(inserted == ["p"])
  }

  @Test func `Queue actions and expand only changes display`() async {
    let post = card("p")
    let (model, spy) = makeModel(recommended: [post])
    await model.load()
    await model.perform(.playNext, on: post)
    await model.perform(.addToPlaylist, on: post)
    model.toggleExpanded(post)
    #expect(model.expandedPostIds.contains("p"))
    await model.perform(.playNow, on: post)
    let inserted = await spy.inserted
    let appended = await spy.appended
    let started = await spy.started
    // The second insert is playNow putting the playing post into the (spy, never-storing) queue.
    #expect(inserted == ["p", "p"])
    #expect(appended == ["p"])
    #expect(started == ["p"])
    model.toggleExpanded(post)
    #expect(model.expandedPostIds.isEmpty)
  }

  @Test func `Empty and loading states`() async {
    let (model, _) = makeModel(recommended: [])
    #expect(model.phase == .loading)
    #expect(!model.isEmpty)
    await model.load()
    #expect(model.isEmpty)
  }

  @Test func `Copy has no platform vanity wording`() {
    let banned = ["点赞", "收藏数", "浏览量", "一楼", "二楼", "层主", "热榜", "排名"]
    for text in HomeCopy.allStrings {
      for word in banned { #expect(!text.contains(word), "\(text) contains \(word)") }
    }
  }
}
