import SharedKit
import SwiftUI

/// Rounded track with one white pill under the chosen option (prototype `Tabs`).
struct PillPicker<Value: Hashable>: View {
  let options: [Value]
  @Binding var selection: Value
  let title: (Value) -> String

  var body: some View {
    HStack(spacing: 0) {
      ForEach(options, id: \.self) { option in
        Button {
          selection = option
        } label: {
          Text(title(option)).dsText(.listRow).fontWeight(.medium)
            .foregroundStyle(DSColor.foreground).frame(maxWidth: .infinity, minHeight: 36)
            .background(
              selection == option ? DSColor.card : .clear, in: RoundedRectangle(cornerRadius: 12)
            )
            .shadow(color: .black.opacity(selection == option ? 0.08 : 0), radius: 3, y: 1)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
      }
    }
    .padding(3).background(DSColor.secondary, in: RoundedRectangle(cornerRadius: 14))
  }
}
