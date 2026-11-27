import SharedKit
import SwiftUI

/// 订阅管理: slogan, remaining quota, player preview, plan table, upgrade button and store links.
struct SubscriptionView: View {
  let currentTier: SubscriptionTier
  var remainingMc: Int?
  var onOpenDocument: (SettingsDocument) -> Void = { _ in }
  var onUpgrade: (SubscriptionTier) -> Void = { _ in }
  var onRestorePurchases: (() async -> String)?
  @State private var selected: SubscriptionTier?
  @State private var isRestoring = false
  @State private var statusMessage: String?

  private var nextTier: SubscriptionTier? { QuotaGateDecider.nextTier(after: currentTier) }
  private var pick: SubscriptionTier? {
    if let selected, SubscriptionPlan.rank(selected) > SubscriptionPlan.rank(currentTier) {
      return selected
    }
    return nextTier
  }

  private var formattedRemainingQuota: String? {
    guard let remainingMc else { return nil }
    let credits = QuotaUsageGuideCatalog.formatCreditsFromMc(remainingMc)
    return "\(String(appLocalized: "本月剩余额度："))\(credits)"
  }

  var body: some View {
    SettingsPage(title: QuotaCopy.subscriptionTitle) {
      VStack(alignment: .leading, spacing: 12) {
        hero
        if let quotaText = formattedRemainingQuota {
          HStack(spacing: 8) {
            Image(systemName: "clock.badge.checkmark").foregroundStyle(DSColor.primary)
            Text(quotaText).dsText(.body).fontWeight(.medium).foregroundStyle(DSColor.foreground)
          }
          .padding(.horizontal, 14).padding(.vertical, 12)
          .frame(maxWidth: .infinity, alignment: .leading)
          .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
        }
        NavigationLink {
          QuotaUsageGuideView()
        } label: {
          ListRow(label: QuotaCopy.usageGuideTitle, isNavigation: true)
        }
        .buttonStyle(.plain)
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

  private var upgradeBar: some View {
    VStack(spacing: 6) {
      if let statusMessage {
        Text(statusMessage).dsText(.secondary).foregroundStyle(DSColor.primary)
          .multilineTextAlignment(.center).padding(.bottom, 4)
      }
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
        if isRestoring {
          ProgressView().frame(minHeight: 40)
        } else {
          footerLink(String(appLocalized: "恢复购买")) {
            Task { await handleRestore() }
          }
        }
        footerLink(String(appLocalized: "管理订阅")) {
          if let url = URL(string: "https://apps.apple.com/account/subscriptions") {
            UIApplication.shared.open(url)
          }
        }
        footerLink(SettingsDocument.terms.title) { onOpenDocument(.terms) }
        footerLink(SettingsDocument.privacy.title) { onOpenDocument(.privacy) }
      }
    }
    .padding(.top, 8)
  }

  private func handleRestore() async {
    guard !isRestoring else { return }
    isRestoring = true
    defer { isRestoring = false }
    if let onRestorePurchases {
      statusMessage = await onRestorePurchases()
    } else {
      statusMessage = String(appLocalized: "已完成订阅状态核验，当前方案为 \(currentTier.rawValue)。")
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
        .frame(minHeight: 44).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }
}
