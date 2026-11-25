import SharedKit
import SwiftUI

struct PlaybackPage: View {
  @ObservedObject var model: SettingsViewModel
  @State private var isTargetOpen = false
  @State private var isPassthroughOpen = false

  var body: some View {
    SettingsPage(title: SettingsSection.playback.title) {
      GroupedSection {
        disclosure(
          SettingsCopy.targetLanguage, model.preferences.targetLanguageTitle, $isTargetOpen)
        if isTargetOpen {
          ForEach(LanguageOption.all) { option in
            Divider().padding(.leading, 16)
            CheckRow(
              label: option.title, isChecked: model.preferences.targetLanguageCode == option.code
            ) {
              model.preferences.targetLanguageCode = option.code
              isTargetOpen = false
            }
          }
        }
      }
      GroupedSection {
        disclosure(
          SettingsCopy.passthroughLanguage,
          String(appLocalized: "已选 \(model.preferences.passthroughLanguageCodes.count) 种"),
          $isPassthroughOpen)
        if isPassthroughOpen {
          ForEach(LanguageOption.all) { option in
            Divider().padding(.leading, 16)
            CheckRow(
              label: option.title,
              isChecked: model.preferences.passthroughLanguageCodes.contains(option.code)
            ) {
              if model.preferences.passthroughLanguageCodes.contains(option.code) {
                model.preferences.passthroughLanguageCodes.remove(option.code)
              } else {
                model.preferences.passthroughLanguageCodes.insert(option.code)
              }
            }
          }
        }
      }
      GroupedSection { languagePacksLink }
      GroupedSection(title: SettingsCopy.groupPlayback) {
        VStack(alignment: .leading, spacing: 8) {
          Text(SettingsCopy.defaultRate).dsText(.listRow).foregroundStyle(DSColor.foreground)
          Picker(SettingsCopy.defaultRate, selection: $model.preferences.defaultRate) {
            ForEach(NowPlayingViewModel.rateChoices, id: \.self) {
              Text(NowPlayingViewModel.format(rate: $0)).tag($0)
            }
          }
          .pickerStyle(.segmented)
        }
        .padding(.horizontal, 16).padding(.vertical, 10)
        Divider().padding(.leading, 16)
        ToggleRow(label: SettingsCopy.autoPlayNext, isOn: $model.preferences.isAutoPlayNextEnabled)
      }
    }
  }

  private var languagePacksLink: some View {
    NavigationLink {
      LanguagePacksPage(
        targetLanguageCode: model.preferences.targetLanguageCode,
        passthroughLanguageCodes: model.preferences.passthroughLanguageCodes)
    } label: {
      ListRow(label: SettingsCopy.localLanguagePacks, isNavigation: true)
    }
    .buttonStyle(.plain)
    .accessibilityIdentifier("settings.row.languagePacks")
  }

  private func disclosure(_ label: String, _ value: String, _ isOpen: Binding<Bool>) -> some View {
    ListRow(
      label: label, value: value, chevronSymbol: "chevron.down",
      chevronRotation: isOpen.wrappedValue ? 180 : 0
    ) { isOpen.wrappedValue.toggle() }
  }
}
