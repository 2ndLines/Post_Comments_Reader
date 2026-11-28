import SharedKit
import SwiftUI

enum SettingsPages {
  @MainActor @ViewBuilder static func page(
    for section: SettingsSection, model: SettingsViewModel,
    v14Hooks: AppV14ServiceHooks = .noop, recentTaskIds: [String] = []
  ) -> some View {
    switch section {
    case .account: AccountPage(model: model)
    case .subscription:
      SubscriptionView(
        currentTier: model.summary?.tier ?? .free,
        remainingQuotaPct: model.remainingQuotaPct,
        quotaResetAtEpochMs: model.quotaResetAtEpochMs,
        referenceRates: model.quotaReferenceRates,
        productPrices: model.storeProductPrices,
        onOpenDocument: { model.openDocument($0) },
        onUpgrade: { tier in Task { _ = await model.upgradeSubscription(to: tier) } },
        onRestorePurchases: { await model.restorePurchases() },
        onAppearLoad: { await model.loadStoreProductPrices() })
    case .playback: PlaybackPage(model: model)
    case .notifications: NotificationsPage(model: model)
    case .appLanguage: AppLanguagePage(model: model)
    case .appearance: AppearancePage(model: model)
    case .security, .storage, .help, .about:
      privacyAndSupportPage(
        for: section, model: model, v14Hooks: v14Hooks, recentTaskIds: recentTaskIds)
    }
  }

  @MainActor @ViewBuilder private static func privacyAndSupportPage(
    for section: SettingsSection, model: SettingsViewModel, v14Hooks: AppV14ServiceHooks,
    recentTaskIds: [String]
  ) -> some View {
    switch section {
    case .security:
      SecurityPage(
        model: model,
        dataExportService: v14Hooks.dataExportService,
        onShareDiagnosticsChanged: v14Hooks.setShareDiagnosticsEnabled)
    case .storage: StoragePage(model: model)
    case .help:
      HelpPage(
        model: model,
        recentTaskIdsProvider: { recentTaskIds },
        onSubmitFeedback: v14Hooks.feedbackService.map { svc in
          { draft in
            try await svc.submitFeedback(
              content: draft.content, appVersion: draft.appVersion, osVersion: draft.osVersion,
              recentTaskIds: draft.recentTaskIds)
          }
        },
        onSubmitComplaint: v14Hooks.complaintService.map { svc in
          { category, taskId, description in
            try await svc.submitComplaint(
              category: category, taskId: taskId, description: description)
          }
        },
        onLoadComplaints: v14Hooks.complaintService.map { svc in
          { try await svc.listComplaints() }
        })
    default: AboutPage(model: model)
    }
  }
}
