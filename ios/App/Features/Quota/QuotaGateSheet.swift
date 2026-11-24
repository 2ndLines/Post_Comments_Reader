import SharedKit
import SwiftUI

struct QuotaGateSheet: View {
  let options: QuotaGateOptions
  let onChoice: (QuotaGateChoice) -> Void

  var body: some View {
    VStack(spacing: 16) {
      Text(QuotaCopy.gateTitle).dsText(.barTitle).foregroundStyle(DSColor.foreground)
        .padding(.top, 24)
      if options.upgradeTarget != nil {
        Button {
          onChoice(.upgrade)
        } label: {
          Text(QuotaCopy.upgrade).frame(maxWidth: .infinity)
        }
        .buttonStyle(.ds(.primary))
      } else {
        Text(QuotaCopy.proRestore).dsText(.body).foregroundStyle(DSColor.mutedForeground)
      }
      Button {
        onChoice(.localReading)
      } label: {
        Text(QuotaCopy.localReading).frame(maxWidth: .infinity)
      }
      .buttonStyle(.ds(.secondary))
      .disabled(!options.isLocalReadingAvailable)
      if !options.isLocalReadingAvailable {
        Text(QuotaCopy.localUnavailable).dsText(.secondary).foregroundStyle(DSColor.mutedForeground)
      }
      Button {
        onChoice(.cancel)
      } label: {
        Text(QuotaCopy.cancel).frame(maxWidth: .infinity)
      }
      .buttonStyle(.ds(.outline))
      Spacer()
    }
    .padding(.horizontal, 20)
    .background(DSColor.background.ignoresSafeArea())
    .presentationDetents([.medium])
  }
}

/// Tier comparison. Prices and quota numbers are not confirmed, so every value reads as a placeholder.
struct SubscriptionView: View {
  var body: some View {
    List {
      Section {
        Text(QuotaCopy.placeholderNote).dsText(.secondary).foregroundStyle(DSColor.mutedForeground)
      }
      ForEach([QuotaCopy.tierFree, QuotaCopy.tierPlus, QuotaCopy.tierPro], id: \.self) { name in
        HStack {
          Text(name).dsText(.listRow)
          Spacer()
          Text(QuotaCopy.pending).dsText(.body).foregroundStyle(DSColor.mutedForeground)
        }
      }
    }
    .navigationTitle(QuotaCopy.subscriptionTitle)
  }
}
