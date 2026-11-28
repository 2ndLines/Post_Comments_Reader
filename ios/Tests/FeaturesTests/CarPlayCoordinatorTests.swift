import CarPlay
import Foundation
import SharedKit
import Testing

@testable import PostCommentsReader

@MainActor
private final class MockCarPlayDataSource: CarPlayDataSource {
  var snapshot: CarPlayStateSnapshot
  private(set) var startedPostIds: [String] = []

  init(snapshot: CarPlayStateSnapshot) {
    self.snapshot = snapshot
  }

  func currentSnapshot() -> CarPlayStateSnapshot { snapshot }

  func startPlaybackFromCarPlay(postId: String) async {
    startedPostIds.append(postId)
  }
}

@Suite("CarPlay Audio Templates & Safety Gates")
@MainActor
struct CarPlayCoordinatorTests {
  private static func sampleCards() -> [PostCardModel] {
    [
      PostCardModel(
        postId: "post_car_1",
        title: "长途驾驶播客讨论",
        sourceDomain: "news.ycombinator.com",
        sourceUrl: URL(string: "https://news.ycombinator.com/item?id=1"),
        excerpt: "这是绝不允许出现在车机屏幕上的原帖正文与评论译文内容。",
        mediaKind: .none,
        estimatedDurationSec: 420,
        isSample: false,
        isFavorite: false
      ),
      PostCardModel(
        postId: "post_car_2",
        title: "开源工具实践经验",
        sourceDomain: "v2ex.com",
        sourceUrl: URL(string: "https://v2ex.com/t/2"),
        excerpt: "另一段不应展示在 CarPlay 的敏感正文片段。",
        mediaKind: .image,
        estimatedDurationSec: 300,
        isSample: false,
        isFavorite: true
      ),
    ]
  }

  @Test("Playlist never exposes post body/comments and redacts titles under lock-screen privacy")
  func playlistExcludesBodyAndRespectsPrivacy() {
    let cards = Self.sampleCards()

    let normalSnapshot = CarPlayStateSnapshot(
      isSignedIn: true,
      isForceUpgradeRequired: false,
      isLockScreenPrivacyEnabled: false,
      hasActivePlayback: true,
      playlistItems: cards
    )
    let normalRows = CarPlayTemplateCoordinator.makeDisplayRows(from: normalSnapshot)
    #expect(normalRows.count == 2)
    #expect(normalRows[0].primaryText == "长途驾驶播客讨论")
    #expect(normalRows[0].secondaryText == "news.ycombinator.com")
    for row in normalRows {
      #expect(!row.primaryText.contains("原帖正文"))
      #expect(!(row.secondaryText ?? "").contains("原帖正文"))
      #expect(!(row.secondaryText ?? "").contains("敏感正文"))
    }

    let privateSnapshot = CarPlayStateSnapshot(
      isSignedIn: true,
      isForceUpgradeRequired: false,
      isLockScreenPrivacyEnabled: true,
      hasActivePlayback: true,
      playlistItems: cards
    )
    let privateRows = CarPlayTemplateCoordinator.makeDisplayRows(from: privateSnapshot)
    #expect(privateRows.count == 2)
    for row in privateRows {
      #expect(row.primaryText == "私密收听中")
      #expect(row.secondaryText == nil)
      #expect(!row.primaryText.contains("长途驾驶"))
      #expect(!row.primaryText.contains("v2ex"))
    }
  }

  @Test("Selecting playlist row starts playback when signed in and not locked")
  func selectingRowStartsPlaybackAndShowsNowPlayingButton() async {
    let snapshot = CarPlayStateSnapshot(
      isSignedIn: true,
      isForceUpgradeRequired: false,
      isLockScreenPrivacyEnabled: false,
      hasActivePlayback: true,
      playlistItems: Self.sampleCards()
    )
    let source = MockCarPlayDataSource(snapshot: snapshot)
    let coordinator = CarPlayTemplateCoordinator(dataSource: source)
    let template = coordinator.makePlaylistTemplate(snapshot: snapshot)

    #expect(template.title == CarPlayTemplateCoordinator.playlistTitle)
    #expect(template.sections.count == 1)
    #expect(template.sections[0].items.count == 2)
    #expect(template.trailingNavigationBarButtons.count == 1)

    let outcome = await coordinator.handleItemSelection(postId: "post_car_1")
    #expect(outcome == .startedAndShowNowPlaying(postId: "post_car_1"))
    #expect(source.startedPostIds == ["post_car_1"])
  }

  @Test("Force upgrade clears CarPlay playlist, hides Now Playing entry, and blocks playback taps")
  func forceUpgradeClearsPlaylistAndBlocksPlayback() async {
    let lockedSnapshot = CarPlayStateSnapshot(
      isSignedIn: true,
      isForceUpgradeRequired: true,
      isLockScreenPrivacyEnabled: false,
      hasActivePlayback: true,
      playlistItems: Self.sampleCards()
    )
    let source = MockCarPlayDataSource(snapshot: lockedSnapshot)
    let coordinator = CarPlayTemplateCoordinator(dataSource: source)
    let template = coordinator.makePlaylistTemplate(snapshot: lockedSnapshot)

    #expect(CarPlayTemplateCoordinator.makeDisplayRows(from: lockedSnapshot).isEmpty)
    #expect(template.sections.isEmpty)
    #expect(template.trailingNavigationBarButtons.isEmpty)
    #expect(template.emptyViewTitleVariants == [ForceUpgradeOverlayView.titleText])
    #expect(template.emptyViewSubtitleVariants == [ForceUpgradeOverlayView.messageText])
    #expect(!CarPlayTemplateCoordinator.canOpenNowPlaying(for: lockedSnapshot))

    let outcome = await coordinator.handleItemSelection(postId: "post_car_1")
    #expect(outcome == .blockedByForceUpgrade)
    #expect(source.startedPostIds.isEmpty)
  }

  @Test("Signed-out state shows phone sign-in hint and rejects CarPlay playback")
  func signedOutBlocksPlayback() async {
    let signedOutSnapshot = CarPlayStateSnapshot(
      isSignedIn: false,
      isForceUpgradeRequired: false,
      isLockScreenPrivacyEnabled: false,
      hasActivePlayback: false,
      playlistItems: Self.sampleCards()
    )
    let source = MockCarPlayDataSource(snapshot: signedOutSnapshot)
    let coordinator = CarPlayTemplateCoordinator(dataSource: source)
    let template = coordinator.makePlaylistTemplate(snapshot: signedOutSnapshot)

    #expect(template.sections.isEmpty)
    #expect(template.emptyViewTitleVariants == [CarPlayTemplateCoordinator.signedOutTitle])
    #expect(template.emptyViewSubtitleVariants == [CarPlayTemplateCoordinator.signedOutSubtitle])

    let outcome = await coordinator.handleItemSelection(postId: "post_car_1")
    #expect(outcome == .blockedBySignedOut)
    #expect(source.startedPostIds.isEmpty)
  }
}
