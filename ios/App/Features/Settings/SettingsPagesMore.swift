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
  @ObservedObject var model: SettingsViewModel
  @State private var openIndex: Int?

  /// Answers follow the prototype's help centre text.
  static let faq: [(question: String, answer: String)] = [
    (
      "为什么提示本月合成时长已用完？",
      "云端合成按实际生成的音频时长计，倍速播放不额外计时，本地缓存里的复听也不计时。用完后可以升级方案，或者改用本机语音朗读。"
    ),
    ("站点登录信息会上传吗？", "不会。登录信息只保存在本机钥匙串里，只用于本机读取帖子，不会上传，也不会写入日志。"),
    ("为什么有的帖子需要登录？", "部分站点的内容需要登录后才能读取。在设置的“隐私与安全”里登录对应站点，就可以收听这些帖子。"),
    ("外语帖子怎么收听？", "默认译成播报语言收听。在播放选项里可以改为朗读原文，个别语种暂不支持原文朗读。免译语言里的帖子会直接朗读原文。"),
    ("怎么删除我的数据？", "在设置的“账号”里选择注销账号，会删除云端账号、时长记录和本机全部数据，无法恢复。只想清理本机内容，可以到“存储空间”。"),
  ]

  var body: some View {
    SettingsPage(title: SettingsSection.help.title) {
      GroupedSection(title: SettingsCopy.groupFAQ) {
        ForEach(Array(Self.faq.enumerated()), id: \.offset) { index, item in
          if index > 0 { Divider().padding(.leading, 16) }
          VStack(alignment: .leading, spacing: 4) {
            Button {
              openIndex = openIndex == index ? nil : index
            } label: {
              HStack(spacing: 12) {
                Text(item.question).dsText(.listRow).foregroundStyle(DSColor.foreground)
                  .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                Image(systemName: "chevron.down").font(.system(size: 13, weight: .semibold))
                  .foregroundStyle(DSColor.mutedForeground.opacity(0.75))
                  .rotationEffect(.degrees(openIndex == index ? 180 : 0))
              }
              .frame(minHeight: 52).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            if openIndex == index {
              Text(item.answer).dsText(.body).foregroundStyle(DSColor.mutedForeground)
                .padding(.bottom, 12)
            }
          }
          .padding(.horizontal, 16)
        }
      }
      GroupedSection {
        ListRow(label: SettingsCopy.feedback) { model.onOpenDocument(.feedback) }
      }
    }
  }
}

struct AboutPage: View {
  @ObservedObject var model: SettingsViewModel

  var body: some View {
    SettingsPage(title: SettingsSection.about.title) {
      GroupedSection { ListRow(label: SettingsCopy.version, value: "2.6.0 (1)") }
      GroupedSection {
        let documents: [SettingsDocument] = [.terms, .privacy, .legal]
        ForEach(documents, id: \.self) { document in
          if document != documents.first { Divider().padding(.leading, 16) }
          ListRow(label: document.title) { model.onOpenDocument(document) }
        }
      }
    }
  }
}
