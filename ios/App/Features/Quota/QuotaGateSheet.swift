import SharedKit
import SwiftUI

/// Shown when a non-sample post starts after the month's synthesis time is used up (PRD 11.3).
struct QuotaGateSheet: View {
  let options: QuotaGateOptions
  let onChoice: (QuotaGateChoice) -> Void
  @Environment(\.dynamicTypeSize) private var dynamicTypeSize

  var body: some View {
    VStack(spacing: 16) {
      VStack(spacing: 8) {
        Image(systemName: "exclamationmark.triangle").font(.system(size: 18))
          .foregroundStyle(DSColor.statusWarningFg).frame(width: 40, height: 40)
          .background(DSColor.statusWarningBg, in: Circle())
        Text(QuotaCopy.gateTitle).dsText(.barTitle).foregroundStyle(DSColor.foreground)
        Text(
          options.isLocalReadingAvailable ? QuotaCopy.canReadLocally : QuotaCopy.cannotReadLocally
        )
        .dsText(.body).foregroundStyle(DSColor.mutedForeground).multilineTextAlignment(.center)
      }
      .padding(.top, 20)
      VStack(spacing: 8) {
        if let target = options.upgradeTarget {
          Button {
            onChoice(.upgrade)
          } label: {
            Text(QuotaCopy.upgradeTo(target.rawValue)).frame(maxWidth: .infinity)
          }
          .buttonStyle(.ds(.primary))
        } else {
          Text(QuotaCopy.nextMonth).dsText(.secondary).foregroundStyle(DSColor.mutedForeground)
        }
        Button {
          onChoice(.localReading)
        } label: {
          Label(QuotaCopy.localReading, systemImage: "waveform").frame(maxWidth: .infinity)
        }
        .buttonStyle(.ds(options.upgradeTarget == nil ? .primary : .secondary))
        .disabled(!options.isLocalReadingAvailable)
        Button {
          onChoice(.cancel)
        } label: {
          Text(QuotaCopy.cancel).frame(maxWidth: .infinity).foregroundStyle(DSColor.mutedForeground)
        }
        .buttonStyle(.plain).frame(minHeight: 44)
      }
      Spacer(minLength: 0)
    }
    .padding(.horizontal, 20).padding(.bottom, 30)
    .background(DSColor.background.ignoresSafeArea())
    .presentationDetents(dynamicTypeSize.isAccessibilitySize ? [.large] : [.height(330)])
  }
}
