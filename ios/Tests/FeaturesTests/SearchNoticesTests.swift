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

  @Test func `Local notification dispatch respects authorization and category toggles`() async {
    let client = SpyUserNotificationClient()
    let prefsBox = MutableNotificationPrefsBox()
    let dispatcher = SystemLocalNotificationDispatcher(
      client: client,
      preferenceReader: { await prefsBox.current }
    )
    let store = AppNoticeStore(
      epochMsProvider: { 1_000 },
      notificationDispatcher: dispatcher
    )

    // Denied or undetermined OS authorization must suppress all dispatches.
    await client.setAuth(.denied)
    await store.record(kind: .postReady, relatedDomain: "x.com")
    #expect(await client.scheduled.isEmpty)

    await client.setAuth(.notDetermined)
    await store.record(kind: .siteLoginExpired, relatedDomain: "v2ex.com")
    #expect(await client.scheduled.isEmpty)

    // Authorized + enabled category dispatches sanitized notification.
    await client.setAuth(.authorized)
    await store.record(
      kind: .siteLoginExpired,
      relatedDomain: "https://secret.example.com/p/1?cookie=raw_secret"
    )
    let firstBatch = await client.scheduled
    #expect(firstBatch.count == 1)
    if let payload = firstBatch.first {
      #expect(!payload.body.contains("http"))
      #expect(!payload.body.contains("secret.example.com"))
      #expect(!payload.body.contains("raw_secret"))
      #expect(payload.userInfo["notice_kind"] == AppNoticeKind.siteLoginExpired.rawValue)
    }

    // Disabled category toggle suppresses dispatch even when OS permission is provisional/authorized.
    await client.setAuth(.provisional)
    await prefsBox.update(
      NotificationCategoryPreferences(
        notifyFetchReady: false,
        notifySiteLoginExpired: false,
        notifySubscriptionReminder: false
      )
    )
    await store.record(kind: .postReady, relatedDomain: "x.com")
    await store.record(kind: .quotaLow, relatedDomain: nil)
    await store.record(kind: .quotaExhausted, relatedDomain: nil)
    #expect(await client.scheduled.count == 1)

    // Re-enabling subscription reminders allows quota notices.
    await prefsBox.update(
      NotificationCategoryPreferences(
        notifyFetchReady: false,
        notifySiteLoginExpired: true,
        notifySubscriptionReminder: true
      )
    )
    await store.record(kind: .quotaExhausted, relatedDomain: nil)
    #expect(await client.scheduled.count == 2)
  }

  @Test func `Notice tap routes to expected destination for all kinds`() async throws {
    let postNotice = AppNotice(
      id: "n_post", kind: .postReady, relatedDomain: "x.com", createdAtEpochMs: 1, isRead: false)
    let loginNotice = AppNotice(
      id: "n_login", kind: .siteLoginExpired, relatedDomain: "v2ex.com", createdAtEpochMs: 2,
      isRead: false)
    let quotaLowNotice = AppNotice(
      id: "n_low", kind: .quotaLow, relatedDomain: nil, createdAtEpochMs: 3, isRead: false)
    let quotaExhaustedNotice = AppNotice(
      id: "n_empty", kind: .quotaExhausted, relatedDomain: nil, createdAtEpochMs: 4, isRead: false)

    #expect(
      NoticesViewModel.destination(for: postNotice, matchedPostId: "post_123")
        == .post(postId: "post_123"))
    #expect(NoticesViewModel.destination(for: loginNotice) == .siteLogin(domain: "v2ex.com"))
    #expect(NoticesViewModel.destination(for: quotaLowNotice) == .subscription)
    #expect(NoticesViewModel.destination(for: quotaExhaustedNotice) == .subscription)

    let model = AppRootModel(
      authenticator: UnconfiguredAccountAuthenticator(), epochMsProvider: { 1_000 })
    await model.home.load()
    let expectedCard = try #require(model.home.posts.first)

    let directPostNotice = AppNotice(
      id: "n_direct", kind: .postReady, relatedDomain: expectedCard.postId, createdAtEpochMs: 5,
      isRead: false)
    model.sheet = .notices
    await model.handleNoticeTap(directPostNotice)
    #expect(model.activeNoticeDestination == .post(postId: expectedCard.postId))
    #expect(model.sheet == .nowPlaying)
    // ControllerBackedPlayback starts playback in its own Task by design (non-blocking start),
    // so wait for that explicit condition with a deadline; a single refresh raced under load.
    let deadline = ContinuousClock.now + .seconds(5)
    await model.nowPlaying.refresh()
    while model.nowPlaying.display.postId != expectedCard.postId, ContinuousClock.now < deadline {
      try await Task.sleep(for: .milliseconds(20))
      await model.nowPlaying.refresh()
    }
    #expect(model.nowPlaying.display.postId == expectedCard.postId)

    await model.handleNoticeTap(loginNotice)
    #expect(model.activeNoticeDestination == .siteLogin(domain: "v2ex.com"))
    #expect(model.browser.isOpen)
    #expect(
      model.browser.target
        == .siteLogin(domain: "v2ex.com", url: try #require(URL(string: "https://v2ex.com/"))))
    await model.browser.close()

    await model.handleNoticeTap(quotaLowNotice)
    #expect(model.activeNoticeDestination == .subscription)
    #expect(model.cover == .settings)
    #expect(model.pendingSettingsSection == .subscription)

    await model.navigate(to: .complaints)
    #expect(model.activeNoticeDestination == .complaints)
    #expect(model.cover == .settings)
    #expect(model.pendingSettingsSection == .help)

    await model.navigate(to: .dataExport)
    #expect(model.activeNoticeDestination == .dataExport)
    #expect(model.cover == .settings)
    #expect(model.pendingSettingsSection == .security)
  }
}

private actor SpyUserNotificationClient: UserNotificationScheduling {
  private var state: NotificationAuthorizationState = .notDetermined
  private(set) var scheduled: [SanitizedNotificationPayload] = []

  func setAuth(_ next: NotificationAuthorizationState) {
    state = next
  }

  func authorizationState() async -> NotificationAuthorizationState {
    state
  }

  func schedule(_ payload: SanitizedNotificationPayload) async {
    scheduled.append(payload)
  }
}

private actor MutableNotificationPrefsBox {
  var current = NotificationCategoryPreferences()

  func update(_ next: NotificationCategoryPreferences) {
    current = next
  }
}
