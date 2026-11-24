import SwiftUI

struct CheckRow: View {
  let label: String
  let isChecked: Bool
  let action: () -> Void

  var body: some View {
    Button(action: action) {
      HStack {
        Text(label).dsText(.listRow).foregroundStyle(DSColor.foreground)
        Spacer()
        if isChecked { Image(systemName: "checkmark").foregroundStyle(DSColor.primary) }
      }
      .padding(.horizontal, 16).frame(minHeight: 52).contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }
}
