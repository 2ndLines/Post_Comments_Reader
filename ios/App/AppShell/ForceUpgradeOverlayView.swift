import CryptoKit
import Foundation
import SharedKit
import SwiftUI

enum ClientUpgradePolicy: String, Codable, Sendable, Equatable {
  case none = "NONE"
  case recommended = "RECOMMENDED"
  case force = "FORCE"
}

struct ClientRuntimeFlags: Codable, Sendable, Equatable {
  let serviceMaintenance: Bool
  let crossLangDisabled: Bool
  let disabledSiteRuleIds: [String]

  static let defaultFlags = ClientRuntimeFlags(
    serviceMaintenance: false,
    crossLangDisabled: false,
    disabledSiteRuleIds: []
  )
}

struct ClientConfigBundlePayload: Codable, Sendable, Equatable {
  let regionCode: RegionCode
  let bundleVersion: String
  let minSupportedVersion: String
  let recommendedVersion: String
  let upgradePolicy: ClientUpgradePolicy
  let serviceMaintenance: Bool
  let crossLangDisabled: Bool
  let disabledSiteRuleIds: [String]
  let issuedAtEpochMs: Int64

  var runtimeFlags: ClientRuntimeFlags {
    ClientRuntimeFlags(
      serviceMaintenance: serviceMaintenance,
      crossLangDisabled: crossLangDisabled,
      disabledSiteRuleIds: disabledSiteRuleIds
    )
  }
}

struct ClientConfigBundleWire: Codable, Sendable, Equatable {
  let payload: ClientConfigBundlePayload
  let signedBundleJws: String

  var bundleVersion: String { payload.bundleVersion }
  var minSupportedVersion: String { payload.minSupportedVersion }
  var recommendedVersion: String { payload.recommendedVersion }
  var upgradePolicy: ClientUpgradePolicy { payload.upgradePolicy }
  var runtimeFlags: ClientRuntimeFlags { payload.runtimeFlags }

  enum CodingKeys: String, CodingKey {
    case signedBundleJws
  }

  init(payload: ClientConfigBundlePayload, signedBundleJws: String) {
    self.payload = payload
    self.signedBundleJws = signedBundleJws
  }

  init(from decoder: any Decoder) throws {
    payload = try ClientConfigBundlePayload(from: decoder)
    let container = try decoder.container(keyedBy: CodingKeys.self)
    signedBundleJws = try container.decode(String.self, forKey: .signedBundleJws)
  }

  func encode(to encoder: any Encoder) throws {
    try payload.encode(to: encoder)
    var container = encoder.container(keyedBy: CodingKeys.self)
    try container.encode(signedBundleJws, forKey: .signedBundleJws)
  }
}

enum ConfigBundleRejectionReason: String, Sendable, Equatable {
  case invalidSignature
  case incompatibleMinVersion
  case invalidPayload
  case transportFailed
}

struct ClientConfigEvaluation: Sendable, Equatable {
  let activeBundleVersion: String
  let upgradePolicy: ClientUpgradePolicy
  let minSupportedVersion: String
  let recommendedVersion: String
  let shouldShowRecommendedPrompt: Bool
  let activeRuntimeFlags: ClientRuntimeFlags
  let isUsingBundledFallback: Bool
  let lastRejectionReason: ConfigBundleRejectionReason?
}

protocol ClientConfigBundleManaging: Sendable {
  func currentEvaluation() async -> ClientConfigEvaluation
  func refreshIfDue(force: Bool) async -> ClientConfigEvaluation
  func markRecommendedPromptShown(version: String) async
}

/// Non-dismissible full-screen blocking modal displayed when server requires a force upgrade (IOS-VER-01).
struct ForceUpgradeOverlayView: View {
  static let titleText = "需要更新版本"
  static let messageText = "当前版本已停止服务，请更新到最新版本"
  static let primaryButtonTitle = "前往更新"
  static let allowsDismissal = false
  static let actionTitles = [primaryButtonTitle]

  let appStoreURL: URL
  let onOpenAppStore: ((URL) -> Void)?

  @Environment(\.openURL) private var openURL

  init(
    appStoreURL: URL = Self.fallbackAppStoreURL,
    onOpenAppStore: ((URL) -> Void)? = nil
  ) {
    self.appStoreURL = appStoreURL
    self.onOpenAppStore = onOpenAppStore
  }

  static var fallbackAppStoreURL: URL {
    URL(string: "https://apps.apple.com") ?? URL(fileURLWithPath: "/")
  }

  var body: some View {
    ZStack {
      DSColor.background.ignoresSafeArea()
      VStack(spacing: 24) {
        Spacer()
        Image(systemName: "arrow.down.app.fill")
          .font(.system(size: 48, weight: .semibold))
          .foregroundStyle(DSColor.primary)
          .accessibilityHidden(true)
        VStack(spacing: 12) {
          Text(String(appLocalized: String.LocalizationValue(Self.titleText)))
            .dsText(.marketingTitle)
            .foregroundStyle(DSColor.foreground)
            .multilineTextAlignment(.center)
          Text(String(appLocalized: String.LocalizationValue(Self.messageText)))
            .dsText(.listRow)
            .foregroundStyle(DSColor.mutedForeground)
            .multilineTextAlignment(.center)
        }
        Spacer()
        Button(action: triggerAppStoreUpdate) {
          Text(String(appLocalized: String.LocalizationValue(Self.primaryButtonTitle)))
            .frame(maxWidth: .infinity, minHeight: 52)
            .contentShape(Capsule())
        }
        .buttonStyle(.ds(.primary))
        .accessibilityIdentifier("forceUpgrade.updateButton")
      }
      .padding(.horizontal, 24)
      .padding(.vertical, 32)
    }
    .interactiveDismissDisabled(true)
  }

  func triggerAppStoreUpdate() {
    if let onOpenAppStore {
      onOpenAppStore(appStoreURL)
    } else {
      openURL(appStoreURL)
    }
  }
}

/// Pauses active playback and locks all hardware/lock-screen/CarPlay remote commands during force upgrade.
enum ForceUpgradeEnforcer {
  static func activate(
    playbackController: any PlaybackControlling,
    remoteCommandRouter: RemoteCommandRouter
  ) async {
    await playbackController.pausePlayback()
    await remoteCommandRouter.setCommandsLockedForForceUpgrade(true)
  }
}
