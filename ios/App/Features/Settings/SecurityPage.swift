import SharedKit
import SwiftUI

struct SecurityPage: View {
  @ObservedObject var model: SettingsViewModel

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
    }
    .task { await model.refreshSites() }
  }
}
