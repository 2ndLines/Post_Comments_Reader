import SharedKit
import SwiftUI

enum SettingsPages {
  @MainActor @ViewBuilder static func page(for section: SettingsSection, model: SettingsViewModel)
    -> some View
  {
    switch section {
    case .account: AccountPage(model: model)
    case .subscription:
      SubscriptionView(
        currentTier: model.summary?.tier ?? .free, onOpenDocument: model.onOpenDocument)
    case .playback: PlaybackPage(model: model)
    case .notifications: NotificationsPage(model: model)
    case .appearance: AppearancePage(model: model)
    case .security: SecurityPage(model: model)
    case .storage: StoragePage(model: model)
    case .help: HelpPage(model: model)
    case .about: AboutPage(model: model)
    }
  }
}

struct AccountPage: View {
  @ObservedObject var model: SettingsViewModel

  var body: some View {
    SettingsPage(title: SettingsSection.account.title) {
      GroupedSection {
        ListRow(label: SettingsCopy.signInMethod, value: model.signInMethodTitle)
        Divider().padding(.leading, 16)
        NavigationLink {
          SubscriptionView(
            currentTier: model.summary?.tier ?? .free, onOpenDocument: model.onOpenDocument)
        } label: {
          ListRow(
            label: SettingsCopy.subscriptionPlan, value: model.summary?.tier.rawValue ?? "",
            isNavigation: true)
        }
        .buttonStyle(.plain)
      }
    } bottom: {
      GroupedSection {
        ListRow(label: SettingsCopy.signOut) { Task { await model.signOut() } }
        Divider().padding(.leading, 16)
        ListRow(label: SettingsCopy.deleteAccount, isDestructive: true) { model.requestErase() }
      }
    }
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
          "已选 \(model.preferences.passthroughLanguageCodes.count) 种", $isPassthroughOpen)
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

  private func disclosure(_ label: String, _ value: String, _ isOpen: Binding<Bool>) -> some View {
    ListRow(
      label: label, value: value, chevronSymbol: "chevron.down",
      chevronRotation: isOpen.wrappedValue ? 180 : 0
    ) { isOpen.wrappedValue.toggle() }
  }
}

struct NotificationsPage: View {
  @ObservedObject var model: SettingsViewModel

  var body: some View {
    SettingsPage(title: SettingsSection.notifications.title) {
      GroupedSection {
        ListRow(label: SettingsCopy.systemPermission, value: SettingsCopy.permissionAllowed) {
          if let url = URL(string: UIApplication.openSettingsURLString) {
            UIApplication.shared.open(url)
          }
        }
      }
      GroupedSection(title: SettingsCopy.groupReminders, footer: SettingsCopy.remindersFooter) {
        ToggleRow(label: SettingsCopy.notifyFetchReady, isOn: $model.preferences.notifyFetchReady)
        Divider().padding(.leading, 16)
        ToggleRow(
          label: SettingsCopy.notifySiteLoginExpired,
          isOn: $model.preferences.notifySiteLoginExpired)
        Divider().padding(.leading, 16)
        ToggleRow(
          label: SettingsCopy.notifySubscription,
          isOn: $model.preferences.notifySubscriptionReminder)
        Divider().padding(.leading, 16)
        ToggleRow(
          label: SettingsCopy.notifyAnnouncements, isOn: $model.preferences.notifyAnnouncements)
      }
    }
  }
}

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
