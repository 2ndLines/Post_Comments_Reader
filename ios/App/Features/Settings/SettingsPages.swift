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
        currentTier: model.summary?.tier ?? .free,
        remainingQuotaMs: model.remainingQuotaMs,
        onOpenDocument: { model.openDocument($0) },
        onRestorePurchases: { await model.restorePurchases() })
    case .playback: PlaybackPage(model: model)
    case .notifications: NotificationsPage(model: model)
    case .appLanguage: AppLanguagePage(model: model)
    case .appearance: AppearancePage(model: model)
    case .security, .storage, .help, .about: privacyAndSupportPage(for: section, model: model)
    }
  }

  @MainActor @ViewBuilder private static func privacyAndSupportPage(
    for section: SettingsSection, model: SettingsViewModel
  ) -> some View {
    switch section {
    case .security: SecurityPage(model: model)
    case .storage: StoragePage(model: model)
    case .help: HelpPage(model: model)
    default: AboutPage(model: model)
    }
  }
}
