import SwiftUI

struct AppLanguagePage: View {
  @ObservedObject var model: SettingsViewModel
  /// What the app launched with; a different choice needs a relaunch to show.
  @State private var launchLanguage = AppLanguage.stored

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
      if model.preferences.appLanguage != launchLanguage {
        Text(SettingsCopy.appLanguageRestart).dsText(.secondary)
          .foregroundStyle(DSColor.mutedForeground).padding(.horizontal, 4)
      }
    }
  }
}
