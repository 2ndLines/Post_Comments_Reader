import SharedKit
import SwiftUI

/// One signed-in site: its name, status and 退出登录.
struct SiteLoginDetailView: View {
  @ObservedObject var model: SettingsViewModel
  let site: SiteSessionSummary
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    SettingsPage(title: site.domain) {
      GroupedSection {
        ListRow(label: SettingsCopy.site, value: site.domain)
        Divider().padding(.leading, 16)
        ListRow(label: SettingsCopy.loginStatus, value: SettingsCopy.siteSignedIn)
      }
      GroupedSection {
        Button {
          Task { await signOut() }
        } label: {
          Text(SettingsCopy.siteSignOut).dsText(.listRow).foregroundStyle(DSColor.destructive)
            .frame(maxWidth: .infinity, minHeight: 52)
        }
        .buttonStyle(.plain)
      }
    }
  }

  private func signOut() async {
    await model.signOutOfSite(site)
    dismiss()
  }
}
