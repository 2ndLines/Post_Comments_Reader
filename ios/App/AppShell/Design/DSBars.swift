import SwiftUI

/// Page bar: round back button, centred title. Sits below the real safe area, not a fixed 54pt.
struct DSNavBar: View {
  let title: String
  var horizontalInsetPt: CGFloat = 20
  var onBack: (() -> Void)?

  var body: some View {
    ZStack {
      Text(title).dsText(.barTitle).foregroundStyle(DSColor.foreground).lineLimit(1)
      HStack {
        if let onBack {
          Button(action: onBack) {
            Image(systemName: "chevron.left").frame(width: 44, height: 44)
          }
          .buttonStyle(.plain)
          .background(DSColor.card, in: Circle())
          .accessibilityLabel("返回")
        }
        Spacer()
      }
    }
    .frame(minHeight: DSButtonStyle.minHeightPt)
    .padding(.horizontal, horizontalInsetPt)
  }
}
