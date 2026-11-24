import SharedKit
import SwiftUI

struct SettingsView: View {
  @ObservedObject var model: SettingsViewModel
  let onClose: () -> Void

  var body: some View {
    NavigationStack {
      List {
        ForEach(model.sections) { section in
          NavigationLink(section.title) { destination(for: section) }
            .dsText(.listRow)
        }
        if let message = model.errorMessage {
          Text(message).dsText(.secondary).foregroundStyle(DSColor.destructive)
        }
      }
      .navigationTitle(SettingsCopy.title)
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("关闭", action: onClose) } }
      .task { await model.refreshSites() }
    }
  }

  @ViewBuilder private func destination(for section: SettingsSection) -> some View {
    switch section {
    case .account: AccountSettingsView(model: model)
    case .siteLogins: SiteLoginsView(model: model)
    case .subscription: SubscriptionView()
    default:
      Text(SettingsCopy.notAvailableYet).dsText(.body).foregroundStyle(DSColor.mutedForeground)
        .navigationTitle(section.title)
    }
  }
}

struct AccountSettingsView: View {
  @ObservedObject var model: SettingsViewModel

  var body: some View {
    List {
      Button(SettingsCopy.signOut) { Task { await model.signOut() } }
      Button(SettingsCopy.deleteAccount, role: .destructive) { model.requestErase() }
    }
    .navigationTitle(SettingsSection.account.title)
    .confirmationDialog(
      SettingsCopy.deleteTitle,
      isPresented: Binding(
        get: { model.isConfirmingErase }, set: { if !$0 { model.cancelErase() } }),
      titleVisibility: .visible
    ) {
      Button(SettingsCopy.deleteConfirm, role: .destructive) { Task { await model.confirmErase() } }
      Button(SettingsCopy.cancel, role: .cancel) { model.cancelErase() }
    } message: {
      Text(SettingsCopy.deleteMessage)
    }
  }
}

struct SiteLoginsView: View {
  @ObservedObject var model: SettingsViewModel

  var body: some View {
    Group {
      if model.hasSites {
        List(model.sites) { site in
          NavigationLink(site.domain) { SiteLoginDetailView(model: model, site: site) }
        }
      } else {
        VStack(spacing: 6) {
          Text(SettingsCopy.siteLoginsEmpty).dsText(.barTitle).foregroundStyle(DSColor.foreground)
          Text(SettingsCopy.siteLoginsHint).dsText(.body).foregroundStyle(DSColor.mutedForeground)
        }
        .multilineTextAlignment(.center).padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .navigationTitle(SettingsSection.siteLogins.title)
    .task { await model.refreshSites() }
  }
}

struct SiteLoginDetailView: View {
  @ObservedObject var model: SettingsViewModel
  let site: SiteSessionSummary
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    List {
      LabeledContent(SettingsCopy.siteSignedIn, value: site.domain)
      Button(SettingsCopy.siteSignOut, role: .destructive) {
        Task {
          await model.signOutOfSite(site)
          dismiss()
        }
      }
    }
    .navigationTitle(site.domain)
  }
}
