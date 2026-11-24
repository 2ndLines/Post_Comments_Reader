import SharedKit
import SwiftUI

struct StoragePage: View {
  @ObservedObject var model: SettingsViewModel
  /// Development figures until real storage accounting is wired.
  private let cacheUsedMb = 38.0
  private let cacheMaxMb = 100.0
  private let totalUsedMb = 126.0
  private let totalMaxMb = 400.0

  var body: some View {
    SettingsPage(title: SettingsSection.storage.title) {
      GroupedSection {
        usageRow(SettingsCopy.audioCache, used: cacheUsedMb, max: cacheMaxMb)
        Divider().padding(.leading, 16)
        usageRow(SettingsCopy.totalUsage, used: totalUsedMb, max: totalMaxMb)
      }
      GroupedSection {
        ToggleRow(label: SettingsCopy.wifiOnlyPrefetch, isOn: $model.preferences.isPrefetchWifiOnly)
      }
      GroupedSection {
        ListRow(label: SettingsCopy.clearAudioCache) {}
        Divider().padding(.leading, 16)
        ListRow(label: SettingsCopy.clearLocalData, isDestructive: true) { model.requestErase() }
      }
    }
  }

  private func usageRow(_ label: String, used: Double, max: Double) -> some View {
    VStack(spacing: 8) {
      HStack {
        Text(label).dsText(.listRow).foregroundStyle(DSColor.foreground)
        Spacer()
        Text("\(Int(used)) / \(Int(max)) MB").dsText(.body).monospacedDigit()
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
          Task {
            await model.signOutOfSite(site)
            dismiss()
          }
        } label: {
          Text(SettingsCopy.siteSignOut).dsText(.listRow).foregroundStyle(DSColor.destructive)
            .frame(maxWidth: .infinity, minHeight: 52)
        }
        .buttonStyle(.plain)
      }
    }
  }
}

struct HelpPage: View {
  private let faq = [
    ("为什么有的帖子需要登录站点？", "部分站点要求登录后才能看到完整内容，登录信息只保存在本机钥匙串。"),
    ("同语种的原文会被改写吗？", "不会。同语种的原帖与评论一字不改，只有外语内容会被翻译。"),
  ]
  @State private var openIndex: Int?

  var body: some View {
    SettingsPage(title: SettingsSection.help.title) {
      GroupedSection(title: SettingsCopy.groupFAQ) {
        ForEach(Array(faq.enumerated()), id: \.offset) { index, item in
          if index > 0 { Divider().padding(.leading, 16) }
          VStack(alignment: .leading, spacing: 6) {
            Button {
              openIndex = openIndex == index ? nil : index
            } label: {
              HStack {
                Text(item.0).dsText(.listRow).foregroundStyle(DSColor.foreground)
                  .multilineTextAlignment(.leading)
                Spacer()
                Image(systemName: "chevron.down").font(.system(size: 13, weight: .semibold))
                  .foregroundStyle(DSColor.mutedForeground.opacity(0.75))
                  .rotationEffect(.degrees(openIndex == index ? 180 : 0))
              }
              .frame(minHeight: 52).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if openIndex == index {
              Text(item.1).dsText(.body).foregroundStyle(DSColor.mutedForeground).padding(
                .bottom, 10)
            }
          }
          .padding(.horizontal, 16)
        }
      }
      GroupedSection { ListRow(label: SettingsCopy.feedback) {} }
    }
  }
}

struct AboutPage: View {
  var body: some View {
    SettingsPage(title: SettingsSection.about.title) {
      GroupedSection { ListRow(label: SettingsCopy.version, value: "2.6.0 (1)") }
    }
  }
}
