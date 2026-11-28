import SharedKit
import SwiftUI

/// Settings root: account card, then grouped rows, each leading to its own page.
struct SettingsView: View {
  @ObservedObject var model: SettingsViewModel
  let onClose: () -> Void
  var v14Hooks: AppV14ServiceHooks = .noop
  var recentTaskIds: [String] = []
  @State private var path: [SettingsSection]

  init(
    model: SettingsViewModel,
    onClose: @escaping () -> Void,
    v14Hooks: AppV14ServiceHooks = .noop,
    initialSection: SettingsSection? = nil,
    recentTaskIds: [String] = []
  ) {
    self.model = model
    self.onClose = onClose
    self.v14Hooks = v14Hooks
    self.recentTaskIds = recentTaskIds
    _path = State(initialValue: initialSection.map { [$0] } ?? [])
  }

  var body: some View {
    NavigationStack(path: $path) {
      SettingsPage(title: SettingsCopy.title, onBack: onClose) {
        VStack(spacing: 10) {
          link(.account) { accountCard }
          GroupedSection {
            navRow(.subscription, "creditcard", value: model.summary?.tier.rawValue ?? "")
          }
        }
        GroupedSection(title: SettingsCopy.groupListening) {
          navRow(.playback, "headphones", value: model.preferences.targetLanguageTitle)
        }
        GroupedSection(title: SettingsCopy.groupGeneral) {
          navRow(.notifications, "bell", value: model.notificationPermission.title)
          Divider().padding(.leading, 16)
          navRow(.appLanguage, "globe", value: model.preferences.appLanguage.title)
          Divider().padding(.leading, 16)
          navRow(.appearance, "paintpalette", value: model.preferences.appearance.title)
        }
        GroupedSection(title: SettingsCopy.groupPrivacy) {
          navRow(
            .security, "checkmark.shield",
            value: model.preferences.isLockScreenPrivacyEnabled
              ? SettingsCopy.lockScreenPrivacyOn : "")
          Divider().padding(.leading, 16)
          navRow(
            .storage, "internaldrive",
            value: SettingsViewModel.formatMegabytes(model.totalUsedMb))
        }
        GroupedSection(title: SettingsCopy.groupSupport) {
          navRow(.help, "questionmark.circle", value: "")
          Divider().padding(.leading, 16)
          navRow(.about, "info.circle", value: "2.6.0 (1)")
        }
        if let message = model.errorMessage {
          Text(message).dsText(.secondary).foregroundStyle(DSColor.destructive)
        }
      }
      .navigationDestination(for: SettingsSection.self) {
        SettingsPages.page(
          for: $0, model: model, v14Hooks: v14Hooks, recentTaskIds: recentTaskIds)
      }
    }
    .task {
      await model.loadAccount()
      await model.refreshSites()
      await model.refreshStorageUsage()
      await model.refreshNotificationPermission()
    }
    .sheet(item: $model.activeDocument) { document in
      SettingsDocumentSheet(document: document) { model.activeDocument = nil }
    }
  }

  private var accountCard: some View {
    HStack(spacing: 14) {
      Image(systemName: "person").font(.system(size: 22)).foregroundStyle(DSColor.primary)
        .frame(width: 48, height: 48).background(DSColor.primary.opacity(0.12), in: Circle())
      VStack(alignment: .leading, spacing: 2) {
        Text(model.summary?.displayName ?? "").dsText(.barTitle).foregroundStyle(DSColor.foreground)
        Text(model.summary?.tier.rawValue ?? "").dsText(.secondary)
          .foregroundStyle(DSColor.mutedForeground)
      }
      Spacer()
      Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold))
        .foregroundStyle(DSColor.mutedForeground.opacity(0.75))
    }
    .padding(.horizontal, 16).frame(minHeight: 72)
    .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
  }

  private func link<Label: View>(_ section: SettingsSection, @ViewBuilder label: () -> Label)
    -> some View
  {
    NavigationLink(value: section, label: label).buttonStyle(.plain)
  }

  private func navRow(_ section: SettingsSection, _ icon: String, value: String) -> some View {
    NavigationLink(value: section) {
      ListRow(label: section.title, value: value, systemImage: icon, isNavigation: true)
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier("settings.row.\(section)")
  }

}
