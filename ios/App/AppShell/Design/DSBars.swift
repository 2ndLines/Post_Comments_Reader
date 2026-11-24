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

/// Bottom-sheet header: grabber, centred title, round glass close button on the right, hairline below.
struct DSSheetHeader: View {
  let title: String
  let onClose: () -> Void

  var body: some View {
    VStack(spacing: 0) {
      Capsule().fill(DSColor.border).frame(width: 36, height: 5).padding(.top, 8)
      ZStack {
        Text(title).dsText(.barTitle).foregroundStyle(DSColor.foreground)
        HStack {
          Spacer()
          DSIconButton(systemName: "xmark", label: "关闭", action: onClose)
        }
        .padding(.trailing, 16)
      }
      .frame(minHeight: 60)
      Divider()
    }
  }
}

/// Large text action used in sheets: 54pt tall, 16pt radius, side by side.
struct DSTextActionStyle: ButtonStyle {
  let isPrimary: Bool

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .dsText(.input).fontWeight(.semibold)
      .foregroundStyle(isPrimary ? DSColor.primaryForeground : DSColor.foreground)
      .frame(maxWidth: .infinity, minHeight: 54)
      .background(
        isPrimary ? DSColor.primary : DSColor.secondary,
        in: RoundedRectangle(cornerRadius: DSRadius.inset)
      )
      .scaleEffect(configuration.isPressed ? DSButtonStyle.pressedScale : 1)
      .animation(.easeOut(duration: 0.1), value: configuration.isPressed)
  }
}
