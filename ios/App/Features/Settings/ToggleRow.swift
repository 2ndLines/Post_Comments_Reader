import SwiftUI

struct ToggleRow: View {
  let label: String
  @Binding var isOn: Bool

  var body: some View {
    Toggle(label, isOn: $isOn).dsText(.listRow).tint(DSColor.switchOn)
      .padding(.horizontal, 16).frame(minHeight: 52)
  }
}
