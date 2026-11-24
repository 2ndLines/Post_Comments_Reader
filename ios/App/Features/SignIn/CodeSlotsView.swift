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
        .frame(maxWidth: .infinity, minHeight: 56)
        .foregroundStyle(.clear)
        .tint(.clear)
        .opacity(0.02)
        .accessibilityLabel("验证码")
    }
    // The whole slot row is the tap target, and focus moves here once a code has been requested.
    .contentShape(Rectangle())
    .onTapGesture { if !isDisabled { isFocused = true } }
    .accessibilityAddTraits(.isButton)
    .onChange(of: isDisabled) { disabled in
      if !disabled { isFocused = true }
    }
  }

  private func slot(_ index: Int) -> some View {
    let digits = Array(code)
    let isActive =
      isFocused && !isDisabled && index == min(digits.count, SignInViewModel.codeLength - 1)
    return Text(index < digits.count ? String(digits[index]) : "")
      .dsText(.emphasis).monospacedDigit()
      .foregroundStyle(DSColor.foreground)
      .frame(maxWidth: .infinity, minHeight: 56)
      .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.inset))
      .overlay(
        RoundedRectangle(cornerRadius: DSRadius.inset)
          .strokeBorder(isActive ? DSColor.primary : .clear, lineWidth: 2)
      )
      .opacity(isDisabled ? 0.6 : 1)
  }
}
