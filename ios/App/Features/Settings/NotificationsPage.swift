import SharedKit
import SwiftUI

struct NotificationsPage: View {
  @ObservedObject var model: SettingsViewModel

  var body: some View {
    SettingsPage(title: SettingsSection.notifications.title) {
      GroupedSection {
        ListRow(
          label: SettingsCopy.systemPermission,
          value: model.notificationPermission.title
        ) {
          Task { await model.handleNotificationPermissionTap() }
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
    .task { await model.refreshNotificationPermission() }
  }
}
