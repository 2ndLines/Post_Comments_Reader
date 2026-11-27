import SharedKit
import SwiftUI

struct AccountPage: View {
  @ObservedObject var model: SettingsViewModel

  var body: some View {
    SettingsPage(title: SettingsSection.account.title) {
      GroupedSection {
        ListRow(label: SettingsCopy.accountName, value: model.summary?.displayName ?? "")
        if let identifier = model.summary?.accountIdentifier, !identifier.isEmpty {
          Divider().padding(.leading, 16)
          ListRow(label: SettingsCopy.accountIdentifier, value: identifier)
        }
        if let supportCode = model.summary?.supportCode, !supportCode.isEmpty {
          Divider().padding(.leading, 16)
          ListRow(label: SettingsCopy.supportCode, value: supportCode)
        }
        Divider().padding(.leading, 16)
        ListRow(label: SettingsCopy.signInMethod, value: model.signInMethodTitle)
        Divider().padding(.leading, 16)
        NavigationLink {
          SubscriptionView(
            currentTier: model.summary?.tier ?? .free,
            remainingQuotaMs: model.remainingQuotaMs,
            onOpenDocument: { model.openDocument($0) },
            onRestorePurchases: { await model.restorePurchases() })
        } label: {
          ListRow(
            label: SettingsCopy.subscriptionPlan, value: model.summary?.tier.rawValue ?? "",
            isNavigation: true)
        }
        .buttonStyle(.plain)
      }
    } bottom: {
      VStack(spacing: 12) {
        Button {
          model.requestSignOut()
        } label: {
          Text(SettingsCopy.signOut).frame(
            maxWidth: .infinity, minHeight: DSButtonStyle.tallHeightPt)
        }
        .buttonStyle(.ds(.outline))
        Button {
          model.requestErase()
        } label: {
          Text(SettingsCopy.deleteAccount).frame(
            maxWidth: .infinity, minHeight: DSButtonStyle.tallHeightPt)
        }
        .buttonStyle(.ds(.destructive))
      }
    }
    .alert(
      SettingsCopy.signOutTitle,
      // The buttons own the state: a binding that cleared it on dismissal would do so before the
      // confirm action ran, and the action would find nothing to confirm.
      isPresented: Binding(get: { model.isConfirmingSignOut }, set: { _ in })
    ) {
      Button(SettingsCopy.cancel, role: .cancel) { model.cancelSignOut() }
      Button(SettingsCopy.signOut, role: .destructive) { Task { await model.signOut() } }
    } message: {
      Text(SettingsCopy.signOutMessage)
    }
    .alert(
      SettingsCopy.deleteTitle,
      isPresented: Binding(get: { model.isConfirmingErase }, set: { _ in })
    ) {
      Button(SettingsCopy.cancel, role: .cancel) { model.cancelErase() }
      Button(SettingsCopy.deleteConfirm, role: .destructive) {
        Task { await model.confirmErase() }
      }
    } message: {
      Text(SettingsCopy.deleteMessage)
    }
  }
}
