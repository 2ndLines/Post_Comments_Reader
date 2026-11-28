import Foundation
import SharedKit

/// Pure formatting utilities for remaining quota percentage and localized reset dates (PRD 11.2, IOS-BILL-01).
/// Never exposes total period quota or absolute remaining points in SubscriptionView.
public enum QuotaDisplayFormatter: Sendable {
  public static func clampedPercentage(_ rawPct: Int) -> Int {
    max(0, min(100, rawPct))
  }

  public static func clampedPercentage(remainingMc: Int, grantedMc: Int) -> Int {
    guard grantedMc > 0, remainingMc > 0 else { return 0 }
    let rawPct = Int((Double(remainingMc) / Double(grantedMc) * 100.0).rounded())
    return max(0, min(100, rawPct))
  }

  public static func remainingSummaryText(remainingQuotaPct: Int) -> String {
    let pct = clampedPercentage(remainingQuotaPct)
    if pct == 0 {
      return String(appLocalized: "剩余额度 0%（本期额度已用完）")
    }
    return String(appLocalized: "剩余额度 \(pct)%")
  }

  public static func resetDateText(
    resetAtEpochMs: Int64?,
    locale: Locale = Locale(identifier: "zh_CN"),
    timeZone: TimeZone = .current
  ) -> String? {
    guard let resetAtEpochMs, resetAtEpochMs > 0 else { return nil }
    let date = Date(timeIntervalSince1970: TimeInterval(resetAtEpochMs) / 1000.0)
    let formatter = DateFormatter()
    formatter.locale = locale
    formatter.timeZone = timeZone
    formatter.dateStyle = .medium
    formatter.timeStyle = .none
    let formattedDate = formatter.string(from: date)
    return String(appLocalized: "额度将于 \(formattedDate) 重置")
  }

  public static func upgradeButtonTitle(
    for tier: SubscriptionTier,
    productPrices: [SubscriptionTier: String]
  ) -> String {
    if let price = productPrices[tier]?.trimmingCharacters(in: .whitespacesAndNewlines),
      !price.isEmpty
    {
      return String(appLocalized: "升级为 \(tier.rawValue)（\(price)）")
    }
    return String(appLocalized: "升级为 \(tier.rawValue)")
  }
}
