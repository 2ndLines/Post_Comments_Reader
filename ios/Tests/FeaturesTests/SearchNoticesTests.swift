import SharedKit
import XCTest

@testable import PostCommentsReader

@MainActor
final class SearchViewModelTests: XCTestCase {
  private func card(_ id: String, _ title: String) -> PostCardModel {
    PostCardModel(
      postId: id, title: title, sourceDomain: "x.com", excerpt: nil, mediaKind: .none,
      isSample: false, isFavorite: false)
  }

  func testIdleResultsAndEmptyStates() async {
    let library = StubPostLibrary(
      recommended: [card("a", "耳机评测"), card("b", "咖啡")], favorites: [])
    let model = SearchViewModel(library: library)
    await model.runSearch()
    XCTAssertEqual(model.phase, .idle)
    model.query = "耳机"
    await model.runSearch()
    XCTAssertEqual(model.phase, .results([card("a", "耳机评测")]))
    model.query = "不存在"
    await model.runSearch()
    XCTAssertEqual(model.phase, .empty)
  }

  func testResultsAreOrdinaryCardsWithNoCounters() async {
    // The card type has no counter or ranking field; this fails to compile if one is added silently.
    let mirror = Mirror(reflecting: card("a", "t"))
    let names = mirror.children.compactMap(\.label)
    for banned in ["likeCount", "favoriteCount", "viewCount", "rank", "floor"] {
      XCTAssertFalse(names.contains(banned))
    }
  }

  func testNoticesEmptyThenListedAndMarkedRead() async {
    let empty = NoticesViewModel(provider: StubNoticeProvider(items: []))
    await empty.refresh()
    XCTAssertTrue(empty.isEmpty)
    let notice = AppNotice(
      id: "n1", kind: .siteLoginExpired, relatedDomain: "a.com", createdAtEpochMs: 1, isRead: false)
    let model = NoticesViewModel(provider: StubNoticeProvider(items: [notice]))
    await model.refresh()
    XCTAssertFalse(model.isEmpty)
    await model.markRead(notice)
    XCTAssertEqual(model.notices.first?.isRead, true)
  }

  func testCopyHasNoPlatformVanityWording() {
    for text in SearchCopy.allStrings {
      for word in ["点赞", "浏览量", "层主", "一楼", "二楼", "热榜"] {
        XCTAssertFalse(text.contains(word))
      }
    }
  }
}
