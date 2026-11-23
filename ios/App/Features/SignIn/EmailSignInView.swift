import Combine
import SwiftUI

struct EmailSignInView: View {
  @ObservedObject var model: SignInViewModel
  let onBack: () -> Void
  private let ticker = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      DSNavBar(title: "", onBack: onBack).padding(.horizontal, -20)
      VStack(alignment: .leading, spacing: 6) {
        Text("邮箱登录或注册").dsText(.marketingTitle).foregroundStyle(DSColor.foreground)
        Text("未注册的邮箱将自动创建账号").dsText(.listRow).foregroundStyle(DSColor.mutedForeground)
      }
      .padding(.top, 16)
      VStack(alignment: .leading, spacing: 24) {
        emailField
        codeField
      }
      .padding(.top, 32)
      Spacer(minLength: 24)
      Button("继续") { Task { await model.confirm() } }
        .buttonStyle(.ds(.primary))
        .frame(maxWidth: .infinity)
        .disabled(!model.canConfirm)
    }
    .padding(.horizontal, 20)
    .padding(.bottom, 20)
    .onReceive(ticker) { _ in model.tick() }
  }

  private var emailField: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("邮箱").dsText(.secondary).foregroundStyle(DSColor.mutedForeground)
      HStack(spacing: 8) {
        TextField("你的邮箱", text: $model.email)
          .dsText(.input)
          .keyboardType(.emailAddress)
          .textContentType(.emailAddress)
          .textInputAutocapitalization(.never)
          .autocorrectionDisabled()
        sendControl
      }
      .padding(.leading, 16).padding(.trailing, 8)
      .frame(minHeight: 56)
      .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.inset))
      errorLine(for: .email)
    }
  }

  @ViewBuilder private var sendControl: some View {
    if model.isCountingDown {
      Text(model.countdownText)
        .dsText(.body).monospacedDigit().foregroundStyle(DSColor.mutedForeground)
        .padding(.horizontal, 12)
        .accessibilityLabel("验证码剩余有效时间")
    } else {
      Button(model.isCodeSent ? "重新获取" : "获取验证码") { Task { await model.requestCode() } }
        .buttonStyle(.ds(.secondary))
        .disabled(!model.canRequestCode)
    }
  }

  private var codeField: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("验证码").dsText(.secondary).foregroundStyle(DSColor.mutedForeground)
      CodeSlotsView(code: $model.code, isDisabled: !model.isCountingDown)
      if model.error?.target == .code {
        errorLine(for: .code)
      } else if model.isCodeExpired {
        Text("验证码已过期，请重新获取").dsText(.secondary).foregroundStyle(DSColor.destructive)
      } else if model.isCodeSent {
        Text("验证码已发送，2 分钟内有效").dsText(.secondary).foregroundStyle(DSColor.mutedForeground)
      }
    }
  }

  @ViewBuilder private func errorLine(for target: SignInErrorTarget) -> some View {
    if let error = model.error, error.target == target, !error.message.isEmpty {
      Text(error.message).dsText(.secondary).foregroundStyle(DSColor.destructive)
        .accessibilityAddTraits(.updatesFrequently)
    }
  }
}
