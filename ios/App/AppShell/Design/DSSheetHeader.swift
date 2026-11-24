import SwiftUI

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
          DSIconButton(systemName: "xmark", label: String(appLocalized: "关闭"), action: onClose)
        }
        .padding(.trailing, 16)
      }
      .frame(minHeight: 60)
      Divider()
    }
  }
}
