import SharedKit
import SwiftUI

/// Server-delivered per-category quota reference consumption rate (IOS-BILL-08).
public struct QuotaReferenceRateDisplay: Sendable, Equatable, Identifiable {
  public let id: String
  public let category: String
  public let pointsPerUnit: Double
  public let unitKey: String

  public init(category: String, pointsPerUnit: Double, unitKey: String) {
    self.id = "\(category):\(unitKey)"
    self.category = category
    self.pointsPerUnit = pointsPerUnit.isFinite ? max(0, pointsPerUnit) : 0
    self.unitKey = unitKey
  }

  public var categoryTitle: String {
    switch category {
    case "TTS":
      return String(appLocalized: "云端语音合成")
    case "NEURAL_TTS":
      return String(appLocalized: "高保真语音合成")
    case "TRANSLATION":
      return String(appLocalized: "跨语种译制")
    case "TEXT_GENERATION":
      return String(appLocalized: "文本整理与导播")
    default:
      return category
    }
  }

  public var formattedRate: String {
    let formattedPoints = String(format: "%.1f", pointsPerUnit)
    let unitLabel: String
    switch unitKey {
    case "PER_AUDIO_MIN":
      unitLabel = String(appLocalized: "分钟音频")
    case "PER_1K_CHARS":
      unitLabel =
        category == "TRANSLATION"
        ? String(appLocalized: "千字翻译") : String(appLocalized: "千字")
    case "PER_POST":
      unitLabel = String(appLocalized: "篇帖子")
    default:
      unitLabel = unitKey
    }
    return String(appLocalized: "约 \(formattedPoints) 点 / \(unitLabel)")
  }
}

/// A single user-facing rule or item explaining quota consumption and synthesis logic.
public struct QuotaUsageGuideItem: Sendable, Equatable, Identifiable {
  public let id: String
  public let title: String
  public let detail: String

  public init(id: String, title: String, detail: String) {
    self.id = id
    self.title = title
    self.detail = detail
  }
}

/// Catalog providing standard quota usage rules and point formatting utilities.
public enum QuotaUsageGuideCatalog: Sendable {
  public static func items() -> [QuotaUsageGuideItem] {
    [
      QuotaUsageGuideItem(
        id: "unified-pool",
        title: String(appLocalized: "统一额度池结算"),
        detail: String(appLocalized: "文本整理、跨语种译制与云端语音合成统一从月度额度池按实际消耗结算（内部计量单位为毫点，1 点等于 1,000 毫点）。")
      ),
      QuotaUsageGuideItem(
        id: "local-free",
        title: String(appLocalized: "复听与本机朗读免扣费"),
        detail: String(appLocalized: "同一账号复听已生成缓存、收听官方样帖，以及使用本机系统语音离线朗读，均不扣减云端额度。")
      ),
      QuotaUsageGuideItem(
        id: "seamless-handover",
        title: String(appLocalized: "收听中途耗尽无缝接力"),
        detail: String(appLocalized: "若单篇收听中途云端额度耗尽，当前帖子不会中断，未播完段落将自动切换为本机语音继续播完。")
      ),
      QuotaUsageGuideItem(
        id: "sliding-window",
        title: String(appLocalized: "滑动窗口按需合成"),
        detail: String(appLocalized: "云端仅随当前播放进度按需提前合成后续片段；暂停收听超过设定时长后自动停止云端预生成，避免后台空耗额度。")
      ),
    ]
  }

  public static func formatCreditsFromMc(_ remainingMc: Int) -> String {
    let clamped = max(0, remainingMc)
    let points = Double(clamped) / 1000.0
    if points <= 0.0001 {
      return String(appLocalized: "0 点")
    }
    if abs(points - Double(Int(points))) < 0.0001 {
      return String(appLocalized: "\(Int(points)) 点")
    }
    return String(format: "%.1f 点", points)
  }
}

/// A dedicated settings page detailing quota consumption rules and per-category reference rates.
public struct QuotaUsageGuideView: View {
  private let guideItems = QuotaUsageGuideCatalog.items()
  public let referenceRates: [QuotaReferenceRateDisplay]

  public init(referenceRates: [QuotaReferenceRateDisplay] = []) {
    self.referenceRates = referenceRates
  }

  public var body: some View {
    SettingsPage(title: QuotaCopy.usageGuideTitle) {
      GroupedSection {
        VStack(alignment: .leading, spacing: 12) {
          Text(String(appLocalized: "额度消耗与云端合成说明"))
            .dsText(.body)
            .fontWeight(.semibold)
            .foregroundStyle(DSColor.foreground)
          Text(String(appLocalized: "本应用采用透明、可预测的毫点扣费机制。所有云端合成与译制行为均在额度页面实时计算。"))
            .dsText(.secondary)
            .foregroundStyle(DSColor.mutedForeground)
        }
        .padding(.vertical, 4)
      }

      if !referenceRates.isEmpty {
        GroupedSection(title: String(appLocalized: "当前方案参考消耗")) {
          ForEach(Array(referenceRates.enumerated()), id: \.element.id) { index, rate in
            if index > 0 {
              Divider().padding(.leading, 16)
            }
            HStack {
              Text(rate.categoryTitle)
                .dsText(.body)
                .foregroundStyle(DSColor.foreground)
              Spacer()
              Text(rate.formattedRate)
                .dsText(.secondary)
                .fontWeight(.medium)
                .foregroundStyle(DSColor.primary)
            }
            .padding(.vertical, 8)
          }
        }
      }

      GroupedSection {
        ForEach(Array(guideItems.enumerated()), id: \.element.id) { index, item in
          if index > 0 {
            Divider().padding(.leading, 16)
          }
          VStack(alignment: .leading, spacing: 6) {
            Text(item.title)
              .dsText(.body)
              .fontWeight(.semibold)
              .foregroundStyle(DSColor.foreground)
            Text(item.detail)
              .dsText(.secondary)
              .foregroundStyle(DSColor.mutedForeground)
          }
          .padding(.vertical, 8)
        }
      }
    }
  }
}
