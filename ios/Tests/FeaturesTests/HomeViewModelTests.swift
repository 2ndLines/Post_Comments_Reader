import SharedKit
import XCTest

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
final class HomeViewModelTests: XCTestCase {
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

  func testRecommendedStartsWithSampleAndSamplePlaybackSkipsQuota() async {
    let sample = card("s", sample: true)
    let (model, spy) = makeModel(recommended: [sample, card("p")])
    await model.load()
    XCTAssertEqual(model.posts.first?.isSample, true)
    await model.perform(.playNow, on: sample)
    await model.perform(.playNow, on: card("p"))
    let reserved = await spy.reserved
    let started = await spy.started
    XCTAssertEqual(reserved, ["p"])
    XCTAssertEqual(started, ["s", "p"])
  }

  func testMiniPlayerTitleSurvivesSwitchingTabs() async {
    let (model, _) = makeModel(recommended: [card("p")])
    await model.load()
    await model.select(.favorites)
    XCTAssertTrue(model.posts.isEmpty)
    XCTAssertEqual(model.title(forPostId: "p"), "p")
    XCTAssertEqual(model.title(forPostId: nil), "")
  }

  func testMenuDiffersByTabAndOnlyFavoritesDelete() async {
    let (model, _) = makeModel(recommended: [card("a")], favorites: [card("f")])
    await model.load()
    XCTAssertEqual(
      model.menuActions(for: card("a")), [.addToPlaylist, .playNext, .viewOriginal, .playNow])
    await model.select(.favorites)
    XCTAssertTrue(model.menuActions(for: card("f")).contains(.delete))
  }

  func testDeleteNeedsConfirmationAndCancelKeepsPost() async {
    let fav = card("f")
    let (model, _) = makeModel(recommended: [], favorites: [fav])
    await model.select(.favorites)
    await model.perform(.delete, on: fav)
    XCTAssertEqual(model.pendingDelete, fav)
    XCTAssertEqual(model.posts.count, 1)
    model.cancelDelete()
    XCTAssertEqual(model.posts.count, 1)
    await model.perform(.delete, on: fav)
    await model.confirmDelete()
    XCTAssertTrue(model.posts.isEmpty)
    XCTAssertTrue(model.isEmpty)
  }

  func testPlayingPostIsAddedToPlaylist() async {
    let post = card("p")
    let (model, spy) = makeModel(recommended: [post])
    await model.load()
    await model.playNow(post)
    let inserted = await spy.inserted
    XCTAssertEqual(inserted, ["p"])
  }

  func testQueueActionsAndExpandOnlyChangesDisplay() async {
    let post = card("p")
    let (model, spy) = makeModel(recommended: [post])
    await model.load()
    await model.perform(.playNext, on: post)
    await model.perform(.addToPlaylist, on: post)
    model.toggleExpanded(post)
    XCTAssertTrue(model.expandedPostIds.contains("p"))
    await model.perform(.playNow, on: post)
    let inserted = await spy.inserted
    let appended = await spy.appended
    let started = await spy.started
    // The second insert is playNow putting the playing post into the (spy, never-storing) queue.
    XCTAssertEqual(inserted, ["p", "p"])
    XCTAssertEqual(appended, ["p"])
    XCTAssertEqual(started, ["p"])
    model.toggleExpanded(post)
    XCTAssertTrue(model.expandedPostIds.isEmpty)
  }

  func testEmptyAndLoadingStates() async {
    let (model, _) = makeModel(recommended: [])
    XCTAssertEqual(model.phase, .loading)
    XCTAssertFalse(model.isEmpty)
    await model.load()
    XCTAssertTrue(model.isEmpty)
  }

  func testCopyHasNoPlatformVanityWording() {
    let banned = ["点赞", "收藏数", "浏览量", "一楼", "二楼", "层主", "热榜", "排名"]
    for text in HomeCopy.allStrings {
      for word in banned { XCTAssertFalse(text.contains(word), "\(text) contains \(word)") }
    }
  }
}
