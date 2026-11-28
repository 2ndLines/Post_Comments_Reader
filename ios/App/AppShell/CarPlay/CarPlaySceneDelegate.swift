import CarPlay
import Combine
import Foundation
import UIKit

/// Bridges the SwiftUI `AppRootModel` lifecycle into UIKit's `CarPlaySceneDelegate`.
@MainActor
final class CarPlayAppBridge {
  static let shared = CarPlayAppBridge()

  private weak var rootModel: AppRootModel?
  private var onStateChanged: (() -> Void)?
  private var cancellables: Set<AnyCancellable> = []

  private init() {}

  func attach(rootModel: AppRootModel) {
    self.rootModel = rootModel
    cancellables.removeAll()
    rootModel.objectWillChange
      .receive(on: RunLoop.main)
      .sink { [weak self] _ in
        self?.onStateChanged?()
      }
      .store(in: &cancellables)
    rootModel.playlist.objectWillChange
      .receive(on: RunLoop.main)
      .sink { [weak self] _ in
        self?.onStateChanged?()
      }
      .store(in: &cancellables)
    onStateChanged?()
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
final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
  private var coordinator: CarPlayTemplateCoordinator?

  func templateApplicationScene(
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

  func templateApplicationScene(
    _ templateApplicationScene: CPTemplateApplicationScene,
    didDisconnectInterfaceController interfaceController: CPInterfaceController
  ) {
    CarPlayAppBridge.shared.setStateObserver(nil)
    coordinator?.disconnect()
    coordinator = nil
  }
}
