import SharedKit
import SwiftUI

struct SecurityPage: View {
  @ObservedObject var model: SettingsViewModel
  var dataExportService: (any DataExportServicing)?
  var onShareDiagnosticsChanged: (@Sendable (Bool) async -> Void)?
  @State private var isPresentingDataExport = false

  var body: some View {
    SettingsPage(title: SettingsSection.security.title) {
      if model.hasSites {
        GroupedSection(
          title: SettingsCopy.groupSiteLogins, footer: SettingsCopy.siteLoginsFooter
        ) {
          ForEach(Array(model.sites.enumerated()), id: \.element.id) { index, site in
            if index > 0 { Divider().padding(.leading, 16) }
            NavigationLink {
              SiteLoginDetailView(model: model, site: site)
            } label: {
              ListRow(label: site.domain, value: SettingsCopy.siteSignedIn, isNavigation: true)
            }
            .buttonStyle(.plain)
          }
          Divider().padding(.leading, 16)
          ListRow(label: SettingsCopy.clearAllSiteLogins, isDestructive: true) {
            Task { await model.signOutOfAllSites() }
          }
        }
      }
      GroupedSection(title: SettingsCopy.groupLockScreen) {
        ToggleRow(
          label: SettingsCopy.lockScreenPrivacy, isOn: $model.preferences.isLockScreenPrivacyEnabled
        )
      }
      GroupedSection(
        title: SettingsCopy.groupPrivacy,
        footer: String(appLocalized: "关闭后仅上报保障播报一致性的完整性校验事件，并立即清除本机待上报诊断队列。")
      ) {
        ToggleRow(
          label: String(appLocalized: "共享诊断数据"),
          isOn: $model.preferences.isShareDiagnosticsEnabled
        )
        .accessibilityIdentifier("security.shareDiagnosticsToggle")
        Divider().padding(.leading, 16)
        ListRow(
          label: String(appLocalized: "导出我的数据"),
          isNavigation: true
        ) {
          isPresentingDataExport = true
        }
        .accessibilityIdentifier("security.exportMyDataRow")
      }
    }
    .task { await model.refreshSites() }
    .onChange(of: model.preferences.isShareDiagnosticsEnabled) { _, nextValue in
      guard let onShareDiagnosticsChanged else { return }
      Task { await onShareDiagnosticsChanged(nextValue) }
    }
    .sheet(isPresented: $isPresentingDataExport) {
      DataExportSheet(service: dataExportService) {
        isPresentingDataExport = false
      }
    }
  }
}
