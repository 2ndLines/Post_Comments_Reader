import SharedKit
import SwiftUI

/// Regional algorithm filing and AI synthesis disclosure view.
public struct ModelFilingDisclosureView: View {
  private let filingItems = RegionBundleProfile.cnAlgorithmFilingItems()

  public init() {}

  public var body: some View {
    SettingsPage(title: SettingsDocument.algorithmFiling.title) {
      GroupedSection {
        VStack(alignment: .leading, spacing: 10) {
          Text(String(appLocalized: "算法备案与合规公示"))
            .dsText(.body)
            .fontWeight(.semibold)
            .foregroundStyle(DSColor.foreground)
          Text(String(appLocalized: "本应用严格遵循 CN-Region 区域隔离与合规规约，所有云端大模型调用与多角色语音合成均已完成相关算法备案。"))
            .dsText(.secondary)
            .foregroundStyle(DSColor.mutedForeground)
        }
        .padding(.vertical, 4)
      }

      GroupedSection {
        VStack(alignment: .leading, spacing: 8) {
          disclosureRow(
            title: String(appLocalized: "区域隔离状态"),
            detail: String(appLocalized: "当前运行于境内合规独立沙箱（CN-Region），与国际版独立隔离，严禁未经授权的跨界数据交互。")
          )
          Divider().padding(.leading, 16)
          disclosureRow(
            title: String(appLocalized: "显式与隐式水印"),
            detail: String(appLocalized: "所有合成语音与多语种导播文本均附带明确的AI合成显式标识与深度溯源隐式水印。")
          )
          Divider().padding(.leading, 16)
          disclosureRow(
            title: String(appLocalized: "零用户语料训练"),
            detail: String(appLocalized: "用户收听、导播整理及反馈语料严格受密码学与本地沙箱保护，绝不用于任何大模型商业训练。")
          )
        }
      }

      GroupedSection {
        ForEach(Array(filingItems.enumerated()), id: \.element.id) { index, item in
          if index > 0 {
            Divider().padding(.leading, 16)
          }
          VStack(alignment: .leading, spacing: 6) {
            Text(item.roleTitle)
              .dsText(.body)
              .fontWeight(.semibold)
              .foregroundStyle(DSColor.foreground)
            Text(item.capabilitySummary)
              .dsText(.secondary)
              .foregroundStyle(DSColor.mutedForeground)
            Text(item.synthesisDisclosure)
              .dsText(.caption)
              .foregroundStyle(DSColor.primary)
          }
          .padding(.vertical, 8)
        }
      }
    }
  }

  private func disclosureRow(title: String, detail: String) -> some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(title).dsText(.body).fontWeight(.semibold).foregroundStyle(DSColor.foreground)
      Text(detail).dsText(.secondary).foregroundStyle(DSColor.mutedForeground)
    }
    .padding(.vertical, 8)
  }
}
