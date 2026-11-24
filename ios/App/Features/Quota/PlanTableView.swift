import SharedKit
import SwiftUI

/// The three-column plan comparison. The chosen upgrade column is highlighted; tiers at or below the
/// current plan cannot be picked.
struct PlanTableView: View {
  let currentTier: SubscriptionTier
  let pick: SubscriptionTier?
  let onSelect: (SubscriptionTier) -> Void

  var body: some View {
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
      onSelect(tier)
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
}
