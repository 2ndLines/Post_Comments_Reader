import SharedKit
import SwiftUI

struct StoragePage: View {
  @ObservedObject var model: SettingsViewModel
  @State private var pending: PendingClear?

  private enum PendingClear {
    case cache, local
  }

  var body: some View {
    SettingsPage(title: SettingsSection.storage.title) {
      GroupedSection {
        usageRow(SettingsCopy.audioCache, used: model.cacheUsedMb, max: model.cacheMaxMb)
        Divider().padding(.leading, 16)
        usageRow(SettingsCopy.totalUsage, used: model.totalUsedMb, max: model.totalMaxMb)
      }
      GroupedSection {
        ToggleRow(label: SettingsCopy.wifiOnlyPrefetch, isOn: $model.preferences.isPrefetchWifiOnly)
      }
      GroupedSection {
        ListRow(label: SettingsCopy.clearAudioCache) { pending = .cache }
        Divider().padding(.leading, 16)
        ListRow(label: SettingsCopy.clearLocalData, isDestructive: true) { pending = .local }
      }
    }
    .alert(
      pending == .local ? SettingsCopy.clearLocalTitle : SettingsCopy.clearCacheTitle,
      isPresented: Binding(get: { pending != nil }, set: { if !$0 { pending = nil } })
    ) {
      Button(SettingsCopy.cancel, role: .cancel) {}
      Button(SettingsCopy.clear, role: .destructive) {
        let choice = pending
        Task {
          if choice == .local {
            await model.clearLocalData()
          } else {
            await model.clearAudioCache()
          }
        }
      }
    } message: {
      Text(pending == .local ? SettingsCopy.clearLocalMessage : SettingsCopy.clearCacheMessage)
    }
    .task { await model.refreshStorageUsage() }
  }

  private func usageRow(_ label: String, used: Double, max: Double) -> some View {
    VStack(spacing: 8) {
      HStack {
        Text(label).dsText(.listRow).foregroundStyle(DSColor.foreground)
        Spacer()
        let formattedUsed =
          used <= 0.05 ? "0" : (used < 10 ? String(format: "%.1f", used) : "\(Int(used.rounded()))")
        Text("\(formattedUsed) / \(Int(max)) MB").dsText(.body).monospacedDigit()
          .foregroundStyle(DSColor.mutedForeground)
      }
      GeometryReader { geo in
        ZStack(alignment: .leading) {
          Capsule().fill(DSColor.secondary)
          Capsule().fill(DSColor.primary).frame(width: geo.size.width * min(1, used / max))
        }
      }
      .frame(height: 4)
    }
    .padding(.horizontal, 16).padding(.vertical, 10)
  }
}
