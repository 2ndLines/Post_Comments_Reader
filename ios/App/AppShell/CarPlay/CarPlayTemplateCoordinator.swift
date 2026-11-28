import CarPlay
import Foundation
import SharedKit

/// Lightweight CarPlay playlist item model that never carries post body, excerpts, or comments.
struct CarPlayPlaylistRow: Sendable, Equatable, Identifiable {
  let postId: String
  let primaryText: String
  let secondaryText: String?

  var id: String { postId }
}

/// Snapshot consumed by `CarPlayTemplateCoordinator` to render CarPlay templates safely.
struct CarPlayStateSnapshot: Sendable, Equatable {
  let isSignedIn: Bool
  let isForceUpgradeRequired: Bool
  let isLockScreenPrivacyEnabled: Bool
  let hasActivePlayback: Bool
  let playlistItems: [PostCardModel]
}

/// Action returned when a CarPlay user taps a playlist row.
enum CarPlaySelectionOutcome: Sendable, Equatable {
  case startedAndShowNowPlaying(postId: String)
  case blockedByForceUpgrade
  case blockedBySignedOut
}

/// Abstract data source so CarPlay templates can be verified deterministically in unit tests.
@MainActor
protocol CarPlayDataSource: AnyObject {
  func currentSnapshot() -> CarPlayStateSnapshot
  func startPlaybackFromCarPlay(postId: String) async
}

/// Coordinates CarPlay's two permitted audio templates ("播放列表" and "正在播放"),
/// enforcing lock-screen privacy redaction (`IOS-PRIV-01`), zero body/comment exposure (`IOS-SYS-03`),
/// and force-upgrade playback lockout (`IOS-VER-01`).
@MainActor
final class CarPlayTemplateCoordinator {
  static let playlistTitle = "播放列表"
  static let nowPlayingButtonTitle = "正在播放"
  static let signedOutTitle = "尚未登录"
  static let signedOutSubtitle = "请在 iPhone 上登录后收听"
  static let emptyPlaylistTitle = "暂无播放列表"
  static let emptyPlaylistSubtitle = "在 iPhone 上添加帖子后即可在此收听"

  private let dataSource: any CarPlayDataSource
  private weak var interfaceController: CPInterfaceController?
  private var playlistTemplate: CPListTemplate?

  init(dataSource: any CarPlayDataSource) {
    self.dataSource = dataSource
  }

  /// Pure projection from `CarPlayStateSnapshot` to privacy-safe rows; never reads `excerpt`.
  static func makeDisplayRows(from snapshot: CarPlayStateSnapshot) -> [CarPlayPlaylistRow] {
    guard snapshot.isSignedIn, !snapshot.isForceUpgradeRequired else { return [] }
    return snapshot.playlistItems.map { card in
      let filtered = LockScreenPrivacyGuard.filterMetadata(
        source: SensitiveNowPlayingSource(
          postId: card.postId,
          postTitle: card.title,
          authorLabel: card.sourceDomain,
          chapterTitle: "",
          subtitleSnippet: nil,
          hasArtwork: false,
          elapsedSec: 0,
          durationSec: Double(card.estimatedDurationSec ?? 0),
          playbackRate: 1.0
        ),
        isPrivacyEnabled: snapshot.isLockScreenPrivacyEnabled
      )
      return CarPlayPlaylistRow(
        postId: card.postId,
        primaryText: filtered.title,
        secondaryText: filtered.artist
      )
    }
  }

  static func emptyStateCopy(
    for snapshot: CarPlayStateSnapshot
  ) -> (title: String, subtitle: String) {
    if snapshot.isForceUpgradeRequired {
      return (ForceUpgradeOverlayView.titleText, ForceUpgradeOverlayView.messageText)
    }
    if !snapshot.isSignedIn {
      return (signedOutTitle, signedOutSubtitle)
    }
    return (emptyPlaylistTitle, emptyPlaylistSubtitle)
  }

  static func canOpenNowPlaying(for snapshot: CarPlayStateSnapshot) -> Bool {
    snapshot.isSignedIn && !snapshot.isForceUpgradeRequired && snapshot.hasActivePlayback
  }

  func connect(interfaceController: CPInterfaceController) {
    self.interfaceController = interfaceController
    configureNowPlayingTemplate(snapshot: dataSource.currentSnapshot())
    let template = makePlaylistTemplate(snapshot: dataSource.currentSnapshot())
    self.playlistTemplate = template
    interfaceController.setRootTemplate(template, animated: false, completion: nil)
  }

  func disconnect() {
    interfaceController = nil
    playlistTemplate = nil
  }

  func refreshTemplates() {
    let snapshot = dataSource.currentSnapshot()
    configureNowPlayingTemplate(snapshot: snapshot)
    guard let template = playlistTemplate else { return }
    apply(snapshot: snapshot, to: template)
  }

  @discardableResult
  func handleItemSelection(postId: String) async -> CarPlaySelectionOutcome {
    let snapshot = dataSource.currentSnapshot()
    if snapshot.isForceUpgradeRequired {
      refreshTemplates()
      return .blockedByForceUpgrade
    }
    if !snapshot.isSignedIn {
      refreshTemplates()
      return .blockedBySignedOut
    }
    await dataSource.startPlaybackFromCarPlay(postId: postId)
    presentNowPlayingIfAllowed()
    return .startedAndShowNowPlaying(postId: postId)
  }

  func makePlaylistTemplate(snapshot: CarPlayStateSnapshot) -> CPListTemplate {
    let template = CPListTemplate(title: Self.playlistTitle, sections: [])
    apply(snapshot: snapshot, to: template)
    return template
  }

  func configureNowPlayingTemplate(snapshot: CarPlayStateSnapshot) {
    let nowPlaying = CPNowPlayingTemplate.shared
    let allowed = snapshot.isSignedIn && !snapshot.isForceUpgradeRequired
    nowPlaying.isUpNextButtonEnabled = allowed
    nowPlaying.isAlbumArtistButtonEnabled = false
    if !allowed {
      nowPlaying.updateNowPlayingButtons([])
    }
  }

  private func apply(snapshot: CarPlayStateSnapshot, to template: CPListTemplate) {
    let rows = Self.makeDisplayRows(from: snapshot)
    let listItems = rows.map { row in
      let item = CPListItem(text: row.primaryText, detailText: row.secondaryText)
      item.handler = { [weak self] _, completion in
        Task { @MainActor [weak self] in
          if let self {
            _ = await self.handleItemSelection(postId: row.postId)
          }
          completion()
        }
      }
      return item
    }
    let sections = listItems.isEmpty ? [] : [CPListSection(items: listItems)]
    let emptyCopy = Self.emptyStateCopy(for: snapshot)
    template.emptyViewTitleVariants = [emptyCopy.title]
    template.emptyViewSubtitleVariants = [emptyCopy.subtitle]
    template.updateSections(sections)
    template.trailingNavigationBarButtons =
      Self.canOpenNowPlaying(for: snapshot)
      ? [
        CPBarButton(title: Self.nowPlayingButtonTitle) { [weak self] _ in
          self?.presentNowPlayingIfAllowed()
        }
      ]
      : []
  }

  private func presentNowPlayingIfAllowed() {
    let snapshot = dataSource.currentSnapshot()
    guard snapshot.isSignedIn, !snapshot.isForceUpgradeRequired else { return }
    guard let interfaceController else { return }
    if interfaceController.topTemplate === CPNowPlayingTemplate.shared { return }
    interfaceController.pushTemplate(CPNowPlayingTemplate.shared, animated: true, completion: nil)
  }
}
