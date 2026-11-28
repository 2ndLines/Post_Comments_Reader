import AVFoundation
import Foundation
import UIKit
import VisionKit

enum CameraPermissionState: Equatable, Sendable {
  case notDetermined
  case authorized
  case denied
  case restricted
}

protocol CameraAuthorizing: Sendable {
  func authorizationStatus() -> CameraPermissionState
  func requestAccess() async -> Bool
}

struct SystemCameraAuthorizer: CameraAuthorizing {
  func authorizationStatus() -> CameraPermissionState {
    switch AVCaptureDevice.authorizationStatus(for: .video) {
    case .notDetermined: return .notDetermined
    case .authorized: return .authorized
    case .denied: return .denied
    case .restricted: return .restricted
    @unknown default: return .denied
    }
  }

  func requestAccess() async -> Bool {
    await AVCaptureDevice.requestAccess(for: .video)
  }
}

@MainActor
protocol TorchControlling: AnyObject {
  var hasTorch: Bool { get }
  var isTorchOn: Bool { get }
  func setTorch(enabled: Bool) -> Bool
}

@MainActor
final class SystemTorchController: TorchControlling {
  var hasTorch: Bool {
    AVCaptureDevice.default(for: .video)?.hasTorch ?? false
  }

  var isTorchOn: Bool {
    AVCaptureDevice.default(for: .video)?.torchMode == .on
  }

  func setTorch(enabled: Bool) -> Bool {
    guard let device = AVCaptureDevice.default(for: .video), device.hasTorch else {
      return false
    }
    do {
      try device.lockForConfiguration()
      defer { device.unlockForConfiguration() }
      device.torchMode = enabled ? .on : .off
      return true
    } catch {
      return false
    }
  }
}

@MainActor
final class QRScannerViewModel: ObservableObject {
  @Published private(set) var permissionState: CameraPermissionState
  @Published private(set) var isTorchOn = false
  @Published private(set) var invalidPayloadMessage: String?

  private let authorizer: any CameraAuthorizing
  private let torchController: any TorchControlling
  private let openSettingsHandler: @MainActor () -> Void
  let isScannerSupported: Bool

  init(
    authorizer: any CameraAuthorizing = SystemCameraAuthorizer(),
    torchController: (any TorchControlling)? = nil,
    openSettingsHandler: (@MainActor () -> Void)? = nil,
    isScannerSupported: Bool = DataScannerViewController.isSupported
      && DataScannerViewController.isAvailable
  ) {
    self.authorizer = authorizer
    self.torchController = torchController ?? SystemTorchController()
    self.openSettingsHandler = openSettingsHandler ?? Self.openSystemSettings
    self.isScannerSupported = isScannerSupported
    self.permissionState = authorizer.authorizationStatus()
  }

  var isTorchAvailable: Bool {
    torchController.hasTorch && permissionState == .authorized && isScannerSupported
  }

  var showsPermissionGuide: Bool {
    permissionState == .denied || permissionState == .restricted
  }

  func requestAccessOnOpen() async {
    let status = authorizer.authorizationStatus()
    if status == .notDetermined {
      let granted = await authorizer.requestAccess()
      if granted {
        permissionState = .authorized
      } else {
        let updated = authorizer.authorizationStatus()
        permissionState = updated == .notDetermined ? .denied : updated
      }
      return
    }
    permissionState = status
  }

  func refreshAuthorizationStatus() {
    permissionState = authorizer.authorizationStatus()
  }

  func openSettings() {
    openSettingsHandler()
  }

  func toggleTorch() {
    let next = !isTorchOn
    if torchController.setTorch(enabled: next) {
      isTorchOn = torchController.isTorchOn
    }
  }

  func turnOffTorch() {
    guard isTorchOn else { return }
    _ = torchController.setTorch(enabled: false)
    isTorchOn = false
  }

  @discardableResult
  func handleScannedPayload(_ payload: String) -> URL? {
    guard let url = AddLinkViewModel.parse(payload) else {
      invalidPayloadMessage = AddLinkCopy.invalidQRCode
      return nil
    }
    invalidPayloadMessage = nil
    turnOffTorch()
    return url
  }

  func resetTransientState() {
    invalidPayloadMessage = nil
    turnOffTorch()
  }

  @MainActor
  private static func openSystemSettings() {
    guard let url = URL(string: UIApplication.openSettingsURLString) else { return }
    UIApplication.shared.open(url)
  }
}
