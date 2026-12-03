import CarPlay
import Foundation
import UIKit

/// Bridges the SwiftUI `AppRootModel` lifecycle into UIKit's `CarPlaySceneDelegate`.
@MainActor
public final class CarPlayAppBridge {
  public static let shared = CarPlayAppBridge()

  private weak var rootModel: AppRootModel?
  private var onStateChanged: (() -> Void)?
  private var snapshotLoop: ObservationLoop?

  private init() {}

  /// Refreshes CarPlay templates only when the snapshot they render actually changes
  /// (`@Observable` tracks exactly the root/playlist/settings properties the snapshot reads).
  public func attach(rootModel: AppRootModel) {
    self.rootModel = rootModel
    snapshotLoop?.cancel()
    snapshotLoop = ObservationLoop(
      read: { [weak self] in self?.currentSnapshot() },
      onChange: { [weak self] _ in self?.onStateChanged?() }
    )
  }

  func setStateObserver(_ observer: (() -> Void)?) {
    onStateChanged = observer
  }

  func makeDataSource() -> any CarPlayDataSource {
    AppRootModelCarPlayDataSource(bridge: self)
  }

  fileprivate func currentSnapshot() -> CarPlayStateSnapshot {
    guard let rootModel else {
      return CarPlayStateSnapshot(
        isSignedIn: false,
        isForceUpgradeRequired: false,
        isLockScreenPrivacyEnabled: false,
        hasActivePlayback: false,
        playlistItems: []
      )
    }
    let hasPlayback =
      rootModel.nowPlaying.display.postId != nil || rootModel.nowPlaying.restoredPlayback != nil
    return CarPlayStateSnapshot(
      isSignedIn: rootModel.phase?.isSignedIn == true,
      isForceUpgradeRequired: rootModel.isForceUpgradeRequired,
      isLockScreenPrivacyEnabled: rootModel.settings.preferences.isLockScreenPrivacyEnabled,
      hasActivePlayback: hasPlayback,
      playlistItems: rootModel.playlist.items
    )
  }

  fileprivate func startPlayback(postId: String) async {
    guard let rootModel, rootModel.phase?.isSignedIn == true, !rootModel.isForceUpgradeRequired
    else { return }
    if let card = await rootModel.library.card(forPostId: postId) {
      await rootModel.home.playNow(card)
    } else {
      await rootModel.playbackStarter.startPlayback(postId: postId)
    }
  }
}

@MainActor
private final class AppRootModelCarPlayDataSource: CarPlayDataSource {
  private let bridge: CarPlayAppBridge

  init(bridge: CarPlayAppBridge) {
    self.bridge = bridge
  }

  func currentSnapshot() -> CarPlayStateSnapshot {
    bridge.currentSnapshot()
  }

  func startPlaybackFromCarPlay(postId: String) async {
    await bridge.startPlayback(postId: postId)
  }
}

/// UIKit scene delegate for `CPTemplateApplicationSceneSessionRoleApplication` (`IOS-SYS-03`).
@MainActor
public final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
  private var coordinator: CarPlayTemplateCoordinator?

  public func templateApplicationScene(
    _ templateApplicationScene: CPTemplateApplicationScene,
    didConnect interfaceController: CPInterfaceController
  ) {
    let coordinator = CarPlayTemplateCoordinator(
      dataSource: CarPlayAppBridge.shared.makeDataSource()
    )
    self.coordinator = coordinator
    coordinator.connect(interfaceController: interfaceController)
    CarPlayAppBridge.shared.setStateObserver { [weak coordinator] in
      coordinator?.refreshTemplates()
    }
  }

  public func templateApplicationScene(
    _ templateApplicationScene: CPTemplateApplicationScene,
    didDisconnectInterfaceController interfaceController: CPInterfaceController
  ) {
    CarPlayAppBridge.shared.setStateObserver(nil)
    coordinator?.disconnect()
    coordinator = nil
  }
}
