import SwiftUI

struct AppLanguagePage: View {
  @ObservedObject var model: SettingsViewModel
  var body: some View {
    SettingsPage(title: SettingsCopy.appLanguage) {
      GroupedSection {
        ForEach(Array(AppLanguage.allCases.enumerated()), id: \.element) { index, language in
          if index > 0 { Divider().padding(.leading, 16) }
          CheckRow(label: language.title, isChecked: model.preferences.appLanguage == language) {
            model.preferences.appLanguage = language
          }
        }
      }
    }
  }
}
