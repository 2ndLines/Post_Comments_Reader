import SharedKit
import SwiftUI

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
      VStack(alignment: .leading, spacing: 12) {
        hero
        playerPreview
      }
      PlanTableView(currentTier: currentTier, pick: pick) { selected = $0 }
      if let pick {
        Text(
          String(
            localized: "升级到 \(pick.rawValue) 后提升：\(gainsText(for: pick))。")
        )
        .dsText(.secondary).foregroundStyle(DSColor.mutedForeground).padding(.horizontal, 4)
      }
    } bottom: {
      upgradeBar
    }
  }

  private func gainsText(for target: SubscriptionTier) -> String {
    SubscriptionPlan.gains(from: currentTier, to: target).formatted(
      .list(type: .and, width: .narrow))
  }

  /// Pinned under the scrolling page: the upgrade button, its price note and the store links.
  private var upgradeBar: some View {
    VStack(spacing: 6) {
      if let pick {
        Button {
          onUpgrade(pick)
        } label: {
          Text("升级为 \(pick.rawValue)").frame(maxWidth: .infinity)
        }
        .buttonStyle(.ds(.primary))
        Text("价格以 App Store 显示为准").dsText(.caption).foregroundStyle(DSColor.mutedForeground)
      }
      HStack(spacing: 16) {
        footerLink(String(appLocalized: "恢复购买")) {}
        footerLink(String(appLocalized: "管理订阅")) {}
        footerLink(SettingsDocument.terms.title) { onOpenDocument(.terms) }
        footerLink(SettingsDocument.privacy.title) { onOpenDocument(.privacy) }
      }
    }
    .padding(.top, 8)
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
        DSSpeakingWave()
      }
      Text("这个观点我不太同意，不过样本量确实值得再看一眼。").dsText(.input)
        .foregroundStyle(DSColor.foreground)
    }
    .padding(.horizontal, 16).padding(.vertical, 14).frame(maxWidth: .infinity, alignment: .leading)
    .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
    .overlay(alignment: .leading) { Rectangle().fill(DSColor.primary).frame(width: 3) }
    .clipShape(RoundedRectangle(cornerRadius: DSRadius.card))
  }

  private func footerLink(_ title: String, _ action: @escaping () -> Void) -> some View {
    Button(action: action) {
      Text(title).dsText(.secondary).fontWeight(.medium).foregroundStyle(DSColor.primary)
        .frame(minHeight: 40)
    }
    .buttonStyle(.plain)
  }
}
