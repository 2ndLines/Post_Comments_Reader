import SharedKit
import SwiftUI

/// Plan comparison data. These figures are the prototype's illustration, not confirmed commercial
/// values: prices and quotas are still to be fixed by the commercial model (PRD 11.1).
enum SubscriptionPlan {
  static let tiers: [SubscriptionTier] = [.free, .plus, .pro]
  static var slogan: String { String(appLocalized: "好讨论，值得被听见") }

  static func rank(_ tier: SubscriptionTier) -> Int { tiers.firstIndex(of: tier) ?? 0 }

  static func eyebrow(for tier: SubscriptionTier) -> String {
    switch tier {
    case .free: return String(appLocalized: "升级订阅")
    case .plus: return String(appLocalized: "PLUS 会员")
    case .pro: return String(appLocalized: "PRO 会员")
    }
  }

  static func heroBody(for tier: SubscriptionTier) -> String {
    switch tier {
    case .free: return String(appLocalized: "把帖子和评论读给你听。通勤、做饭、散步，都能跟上讨论。")
    case .plus: return String(appLocalized: "想听得更细？PRO 解锁深度详略、全部播报风格和高保真音色。")
    case .pro: return String(appLocalized: "你已解锁全部能力。时长用完后，仍可用本机语音继续收听。")
    }
  }

  struct Row: Sendable {
    let label: String
    let value: @Sendable (SubscriptionTier) -> String
  }

  static var rows: [Row] {
    [
      Row(label: String(appLocalized: "每月合成")) {
        String(appLocalized: "\([SubscriptionTier.free: 30, .plus: 600, .pro: 2_400][$0] ?? 0) 分钟")
      },
      Row(label: String(appLocalized: "内容详略")) {
        $0 == .pro ? String(appLocalized: "含深度") : String(appLocalized: "精简、标准")
      },
      Row(label: String(appLocalized: "偏好控制")) {
        $0 == .free
          ? String(appLocalized: "基础过滤")
          : ($0 == .plus ? String(appLocalized: "加权开关") : String(appLocalized: "全部风格"))
      },
      Row(label: String(appLocalized: "跨语种翻译")) {
        $0 == .free
          ? String(appLocalized: "基础翻译")
          : ($0 == .plus ? String(appLocalized: "口语翻译") : String(appLocalized: "精译"))
      },
      Row(label: String(appLocalized: "声音")) {
        $0 == .free
          ? String(appLocalized: "基础音色")
          : ($0 == .plus ? String(appLocalized: "自然音色") : String(appLocalized: "高保真多情绪"))
      },
    ]
  }

  /// Row labels that improve when moving from one plan to another.
  static func gains(from current: SubscriptionTier, to target: SubscriptionTier) -> [String] {
    rows.filter { $0.value(target) != $0.value(current) }.map(\.label)
  }

  static func tag(for tier: SubscriptionTier, current: SubscriptionTier) -> String? {
    if tier == current { return String(appLocalized: "当前方案") }
    if rank(tier) < rank(current) { return nil }
    return tier == .plus ? String(appLocalized: "推荐") : String(appLocalized: "全部解锁")
  }
}
