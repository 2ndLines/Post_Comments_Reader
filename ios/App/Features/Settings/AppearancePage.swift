import SharedKit
import SwiftUI

struct AppearancePage: View {
  @ObservedObject var model: SettingsViewModel

  var body: some View {
    SettingsPage(title: SettingsSection.appearance.title) {
      GroupedSection(title: SettingsCopy.groupTheme) {
        ForEach(Array(AppearanceMode.allCases.enumerated()), id: \.element) { index, mode in
          if index > 0 { Divider().padding(.leading, 16) }
          CheckRow(label: mode.title, isChecked: model.preferences.appearance == mode) {
            model.preferences.appearance = mode
          }
        }
      }
    }
  }
}
