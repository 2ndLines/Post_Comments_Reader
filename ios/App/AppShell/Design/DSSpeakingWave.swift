import SwiftUI

/// The prototype's "speaking" indicator: four 2pt orange bars that breathe out of phase
/// (`.speaking-bar` in the prototype stylesheet). Still when Reduce Motion is on.
struct DSSpeakingWave: View {
  @Environment(\.accessibilityReduceMotion) private var reduceMotion
  @Environment(\.colorScheme) private var scheme
  @State private var isExpanded = false

  private let periodsSec: [Double] = [0.9, 0.7, 1.1, 0.8]
  private let delaysSec: [Double] = [0, 0.3, 0.55, 0.15]

  private var barColor: Color {
    scheme == .dark
      ? Color(red: 0.984, green: 0.573, blue: 0.235) : Color(red: 0.976, green: 0.451, blue: 0.086)
  }

  var body: some View {
    HStack(spacing: 0) {
      ForEach(0..<periodsSec.count, id: \.self) { index in
        if index > 0 { Spacer(minLength: 0) }
        Capsule().fill(barColor).frame(width: 2, height: 13)
          .scaleEffect(y: isExpanded || reduceMotion ? 1 : 0.3)
          .animation(
            reduceMotion
              ? nil
              : .easeInOut(duration: periodsSec[index]).repeatForever(autoreverses: true)
                .delay(delaysSec[index]),
            value: isExpanded)
      }
    }
    .frame(width: 14, height: 13)
    .onAppear { isExpanded = true }
    .accessibilityElement().accessibilityLabel("正在说话")
  }
}
