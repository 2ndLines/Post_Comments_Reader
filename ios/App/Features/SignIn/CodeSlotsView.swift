import SwiftUI

/// Six digit slots drawn over one real text field, so the numeric keyboard, one-time-code autofill and pasting keep working.
struct CodeSlotsView: View {
  @Binding var code: String
  let isDisabled: Bool
  @FocusState private var isFocused: Bool

  var body: some View {
    ZStack {
      HStack(spacing: 8) {
        ForEach(0..<SignInViewModel.codeLength, id: \.self) { index in
          slot(index)
        }
      }
      .accessibilityHidden(true)
      TextField("", text: $code)
        .keyboardType(.numberPad)
        .textContentType(.oneTimeCode)
        .focused($isFocused)
        .disabled(isDisabled)
        .opacity(0.02)
        .accessibilityLabel("验证码")
    }
  }

  private func slot(_ index: Int) -> some View {
    let digits = Array(code)
    let isActive =
      isFocused && !isDisabled && index == min(digits.count, SignInViewModel.codeLength - 1)
    return Text(index < digits.count ? String(digits[index]) : "")
      .font(.system(size: 24, weight: .semibold).monospacedDigit())
      .foregroundStyle(DSColor.foreground)
      .frame(maxWidth: .infinity, minHeight: 56)
      .background(DSColor.card, in: RoundedRectangle(cornerRadius: 14))
      .overlay(
        RoundedRectangle(cornerRadius: 14)
          .strokeBorder(isActive ? DSColor.primary : .clear, lineWidth: 2)
      )
      .opacity(isDisabled ? 0.6 : 1)
  }
}
