import SharedKit
import SwiftUI

/// Plan comparison data. These figures are the prototype's illustration, not confirmed commercial
/// values: prices and quotas are still to be fixed by the commercial model (PRD 11.1).
enum SubscriptionPlan {
  static let tiers: [SubscriptionTier] = [.free, .plus, .pro]
  static let slogan = "好讨论，值得被听见"

  static func rank(_ tier: SubscriptionTier) -> Int { tiers.firstIndex(of: tier) ?? 0 }

  static func eyebrow(for tier: SubscriptionTier) -> String {
    switch tier {
    case .free: return "升级订阅"
    case .plus: return "PLUS 会员"
    case .pro: return "PRO 会员"
    }
  }

  static func heroBody(for tier: SubscriptionTier) -> String {
    switch tier {
    case .free: return "把帖子和评论读给你听。通勤、做饭、散步，都能跟上讨论。"
    case .plus: return "想听得更细？PRO 解锁深度详略、全部播报风格和高保真音色。"
    case .pro: return "你已解锁全部能力。时长用完后，仍可用本机语音继续收听。"
    }
  }

  struct Row: Sendable {
    let label: String
    let value: @Sendable (SubscriptionTier) -> String
  }

  static let rows: [Row] = [
    Row(label: "每月合成") { "\([SubscriptionTier.free: 30, .plus: 600, .pro: 2_400][$0] ?? 0) 分钟" },
    Row(label: "内容详略") { $0 == .pro ? "含深度" : "精简、标准" },
    Row(label: "偏好控制") { $0 == .free ? "基础过滤" : ($0 == .plus ? "加权开关" : "全部风格") },
    Row(label: "跨语种翻译") { $0 == .free ? "基础翻译" : ($0 == .plus ? "口语翻译" : "精译") },
    Row(label: "声音") { $0 == .free ? "基础音色" : ($0 == .plus ? "自然音色" : "高保真多情绪") },
  ]

  /// Row labels that improve when moving from one plan to another.
  static func gains(from current: SubscriptionTier, to target: SubscriptionTier) -> [String] {
    rows.filter { $0.value(target) != $0.value(current) }.map(\.label)
  }

  static func tag(for tier: SubscriptionTier, current: SubscriptionTier) -> String? {
    if tier == current { return "当前方案" }
    if rank(tier) < rank(current) { return nil }
    return tier == .plus ? "推荐" : "全部解锁"
  }
}

/// 订阅管理: slogan, a player preview, the plan table, an upgrade button and store links.
struct SubscriptionView: View {
  let currentTier: SubscriptionTier
  var onOpenDocument: (SettingsDocument) -> Void = { _ in }
  var onUpgrade: (SubscriptionTier) -> Void = { _ in }
  @State private var selected: SubscriptionTier?

  private var nextTier: SubscriptionTier? { QuotaGateDecider.nextTier(after: currentTier) }
  private var pick: SubscriptionTier? {
    if let selected, SubscriptionPlan.rank(selected) > SubscriptionPlan.rank(currentTier) {
      return selected
    }
    return nextTier
  }

  var body: some View {
    SettingsPage(title: QuotaCopy.subscriptionTitle) {
      hero
      playerPreview
      planTable
      if let pick {
        Text(
          "升级到 \(pick.rawValue) 后提升：\(SubscriptionPlan.gains(from: currentTier, to: pick).joined(separator: "、"))。"
        )
        .dsText(.secondary).foregroundStyle(DSColor.mutedForeground).padding(.horizontal, 4)
        Button {
          onUpgrade(pick)
        } label: {
          Text("升级为 \(pick.rawValue)").frame(maxWidth: .infinity)
        }
        .buttonStyle(.ds(.primary))
      }
      footer
    }
  }

  private var hero: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text(SubscriptionPlan.eyebrow(for: currentTier)).dsText(.caption).fontWeight(.semibold)
        .foregroundStyle(DSColor.primary)
      Text(SubscriptionPlan.slogan).dsText(.marketingTitle).foregroundStyle(DSColor.foreground)
      Text(SubscriptionPlan.heroBody(for: currentTier)).dsText(.body)
        .foregroundStyle(DSColor.mutedForeground)
    }
    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, 2)
  }

  private var playerPreview: some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Text("M").dsText(.caption).fontWeight(.bold).foregroundStyle(DSColor.primary)
          .frame(width: 24, height: 24).background(DSColor.primary.opacity(0.1), in: Circle())
        Text("Mia").dsText(.body).fontWeight(.semibold).foregroundStyle(DSColor.foreground)
        Image(systemName: "waveform").foregroundStyle(DSColor.primary)
      }
      Text("这个观点我不太同意，不过样本量确实值得再看一眼。").dsText(.input)
        .foregroundStyle(DSColor.foreground)
    }
    .padding(.horizontal, 16).padding(.vertical, 14).frame(maxWidth: .infinity, alignment: .leading)
    .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
    .overlay(alignment: .leading) { Rectangle().fill(DSColor.primary).frame(width: 3) }
    .clipShape(RoundedRectangle(cornerRadius: DSRadius.card))
  }

  private var planTable: some View {
    Grid(horizontalSpacing: 0, verticalSpacing: 0) {
      GridRow {
        Color.clear.frame(width: 76, height: 1)
        ForEach(SubscriptionPlan.tiers, id: \.self) { tier in planHead(tier) }
      }
      ForEach(SubscriptionPlan.rows, id: \.label) { row in
        GridRow {
          Text(row.label).dsText(.caption).foregroundStyle(DSColor.mutedForeground)
            .frame(width: 76, alignment: .leading).padding(.leading, 14)
          ForEach(SubscriptionPlan.tiers, id: \.self) { tier in cell(row, tier) }
        }
        .frame(minHeight: 48)
        .overlay(alignment: .top) { Divider() }
      }
    }
    .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
    .clipShape(RoundedRectangle(cornerRadius: DSRadius.card))
  }

  private func planHead(_ tier: SubscriptionTier) -> some View {
    let isBelow = SubscriptionPlan.rank(tier) <= SubscriptionPlan.rank(currentTier)
    let isSelected = !isBelow && tier == pick
    return Button {
      selected = tier
    } label: {
      VStack(spacing: 2) {
        Text(tier.rawValue).dsText(.input).fontWeight(.bold)
        if let tag = SubscriptionPlan.tag(for: tier, current: currentTier) {
          Text(tag).dsText(.badge).fontWeight(.medium)
            .foregroundStyle(
              isSelected ? DSColor.primaryForeground.opacity(0.85) : DSColor.mutedForeground)
        }
      }
      .foregroundStyle(isSelected ? DSColor.primaryForeground : DSColor.foreground)
      .frame(maxWidth: .infinity, minHeight: 60)
      .background(
        isSelected ? DSColor.primary : .clear,
        in: UnevenRoundedRectangle(topLeadingRadius: 16, topTrailingRadius: 16))
    }
    .buttonStyle(.plain).disabled(isBelow)
  }

  private func cell(_ row: SubscriptionPlan.Row, _ tier: SubscriptionTier) -> some View {
    let isColumn = tier == pick
    let isGain = isColumn && row.value(tier) != row.value(currentTier)
    return Text(row.value(tier)).dsText(.secondary).fontWeight(isGain ? .semibold : .regular)
      .foregroundStyle(isGain ? DSColor.primary : DSColor.foreground).multilineTextAlignment(
        .center
      )
      .frame(maxWidth: .infinity, minHeight: 48).padding(.horizontal, 4)
      .background(Rectangle().fill(isColumn ? DSColor.primary.opacity(0.07) : Color.clear))
  }

  private func footerLink(_ title: String, _ action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title).dsText(.secondary).fontWeight(.medium).foregroundStyle(DSColor.primary)
    }
    .buttonStyle(.plain)
  }

  private var footer: some View {
    VStack(spacing: 10) {
      Text("价格以 App Store 显示为准").dsText(.caption).foregroundStyle(DSColor.mutedForeground)
      HStack(spacing: 16) {
        footerLink("恢复购买") {}
        footerLink("管理订阅") {}
        footerLink(SettingsDocument.terms.title) { onOpenDocument(.terms) }
        footerLink(SettingsDocument.privacy.title) { onOpenDocument(.privacy) }
      }
    }
    .frame(maxWidth: .infinity)
  }
}
