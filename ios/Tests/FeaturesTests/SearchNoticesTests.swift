import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

@MainActor
struct SearchViewModelTests {
  private func card(_ id: String, _ title: String) -> PostCardModel {
    PostCardModel(
      postId: id, title: title, sourceDomain: "x.com", excerpt: nil, mediaKind: .none,
      isSample: false, isFavorite: false)
  }

  @Test func `Idle results and empty states`() async {
    let library = StubPostLibrary(
      recommended: [card("a", "耳机评测"), card("b", "咖啡")], favorites: [])
    let model = SearchViewModel(library: library)
    await model.runSearch()
    #expect(model.phase == .idle)
    model.query = "耳机"
    await model.runSearch()
    #expect(model.phase == .results([card("a", "耳机评测")]))
    model.query = "不存在"
    await model.runSearch()
    #expect(model.phase == .empty)
    model.reset()
    #expect(model.query.isEmpty)
    #expect(model.phase == .idle)
  }

  @Test func `Results are ordinary cards with no counters`() async {
    // The card type has no counter or ranking field; this fails to compile if one is added silently.
    let mirror = Mirror(reflecting: card("a", "t"))
    let names = mirror.children.compactMap(\.label)
    for banned in ["likeCount", "favoriteCount", "viewCount", "rank", "floor"] {
      #expect(!names.contains(banned))
    }
  }

  @Test func `Notices empty then listed and marked read`() async {
    let empty = NoticesViewModel(provider: StubNoticeProvider(items: []))
    await empty.refresh()
    #expect(empty.isEmpty)
    let notice = AppNotice(
      id: "n1", kind: .siteLoginExpired, relatedDomain: "a.com", createdAtEpochMs: 1, isRead: false)
    let model = NoticesViewModel(provider: StubNoticeProvider(items: [notice]))
    await model.refresh()
    #expect(!model.isEmpty)
    await model.markRead(notice)
    #expect((model.notices.first?.isRead) == true)
  }

  @Test func `Copy has no platform vanity wording`() {
    for text in SearchCopy.allStrings {
      for word in ["点赞", "浏览量", "层主", "一楼", "二楼", "热榜"] {
        #expect(!text.contains(word))
      }
    }
  }
}
