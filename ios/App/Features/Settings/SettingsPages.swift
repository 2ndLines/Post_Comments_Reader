import SharedKit
import SwiftUI

enum SettingsPages {
  @MainActor @ViewBuilder static func page(for section: SettingsSection, model: SettingsViewModel)
    -> some View
  {
    switch section {
    case .account: AccountPage(model: model)
    case .subscription:
      SubscriptionView(
        currentTier: model.summary?.tier ?? .free, onOpenDocument: model.onOpenDocument)
    case .playback: PlaybackPage(model: model)
    case .notifications: NotificationsPage(model: model)
    case .appearance: AppearancePage(model: model)
    case .security: SecurityPage(model: model)
    case .storage: StoragePage(model: model)
    case .help: HelpPage(model: model)
    case .about: AboutPage(model: model)
    }
  }
}
