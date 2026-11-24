import SwiftUI

/// Tier comparison. Prices and quota numbers are not confirmed, so every value reads as a placeholder.
struct SubscriptionView: View {
  var body: some View {
    SettingsPage(title: QuotaCopy.subscriptionTitle) {
      GroupedSection {
        Text(QuotaCopy.placeholderNote).dsText(.secondary).foregroundStyle(DSColor.mutedForeground)
          .padding(16).frame(maxWidth: .infinity, alignment: .leading)
      }
      GroupedSection {
        ForEach(
          Array([QuotaCopy.tierFree, QuotaCopy.tierPlus, QuotaCopy.tierPro].enumerated()),
          id: \.offset
        ) { index, name in
          if index > 0 { Divider().padding(.leading, 16) }
          ListRow(label: name, value: QuotaCopy.pending)
        }
      }
    }
  }
}
