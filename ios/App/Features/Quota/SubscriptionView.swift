import SharedKit
import SwiftUI

/// 订阅管理: slogan, remaining quota percentage & reset date, player preview, plan table, and store links.
struct SubscriptionView: View {
  let currentTier: SubscriptionTier
  let remainingQuotaPct: Int?
  let quotaResetAtEpochMs: Int64?
  let referenceRates: [QuotaReferenceRateDisplay]
  let productPrices: [SubscriptionTier: String]
  let onOpenDocument: (SettingsDocument) -> Void
  let onUpgrade: (SubscriptionTier) -> Void
  let onRestorePurchases: (() async -> String)?
  let onAppearLoad: (() async -> Void)?
  @State private var selected: SubscriptionTier?
  @State private var isRestoring = false
  @State private var statusMessage: String?

  init(
    currentTier: SubscriptionTier,
    remainingQuotaPct: Int? = nil,
    quotaResetAtEpochMs: Int64? = nil,
    referenceRates: [QuotaReferenceRateDisplay] = [],
    productPrices: [SubscriptionTier: String] = [:],
    remainingMc: Int? = nil,
    onOpenDocument: @escaping (SettingsDocument) -> Void = { _ in },
    onUpgrade: @escaping (SubscriptionTier) -> Void = { _ in },
    onRestorePurchases: (() async -> String)? = nil,
    onAppearLoad: (() async -> Void)? = nil
  ) {
    self.currentTier = currentTier
    if let remainingQuotaPct {
      self.remainingQuotaPct = QuotaDisplayFormatter.clampedPercentage(remainingQuotaPct)
    } else if let remainingMc, remainingMc <= 0 {
      self.remainingQuotaPct = 0
    } else {
      self.remainingQuotaPct = nil
    }
    self.quotaResetAtEpochMs = quotaResetAtEpochMs
    self.referenceRates = referenceRates
    self.productPrices = productPrices
    self.onOpenDocument = onOpenDocument
    self.onUpgrade = onUpgrade
    self.onRestorePurchases = onRestorePurchases
    self.onAppearLoad = onAppearLoad
  }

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
        if let pct = remainingQuotaPct {
          quotaPercentageCard(clampedPct: QuotaDisplayFormatter.clampedPercentage(pct))
        }
        NavigationLink {
          QuotaUsageGuideView(referenceRates: referenceRates)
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
    .task {
      await onAppearLoad?()
    }
  }

  private func quotaPercentageCard(clampedPct: Int) -> some View {
    VStack(alignment: .leading, spacing: 8) {
      HStack(spacing: 8) {
        Image(systemName: clampedPct == 0 ? "exclamationmark.circle" : "clock.badge.checkmark")
          .foregroundStyle(clampedPct == 0 ? DSColor.statusWarningFg : DSColor.primary)
        Text(QuotaDisplayFormatter.remainingSummaryText(remainingQuotaPct: clampedPct))
          .dsText(.body).fontWeight(.medium).foregroundStyle(DSColor.foreground)
          .accessibilityIdentifier("subscription.remainingQuotaPctLabel")
      }
      ProgressView(value: Double(clampedPct), total: 100.0)
        .tint(clampedPct == 0 ? DSColor.statusWarningFg : DSColor.primary)
      if let resetText = QuotaDisplayFormatter.resetDateText(resetAtEpochMs: quotaResetAtEpochMs) {
        Text(resetText)
          .dsText(.caption)
          .foregroundStyle(DSColor.mutedForeground)
      }
    }
    .padding(.horizontal, 14).padding(.vertical, 12)
    .frame(maxWidth: .infinity, alignment: .leading)
    .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.card))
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
          Text(QuotaDisplayFormatter.upgradeButtonTitle(for: pick, productPrices: productPrices))
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.ds(.primary))
        Text(
          productPrices[pick] != nil
            ? String(appLocalized: "按所选方案自动续订，可随时在 App Store 取消")
            : String(appLocalized: "价格以 App Store 显示为准")
        )
        .dsText(.caption).foregroundStyle(DSColor.mutedForeground)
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
