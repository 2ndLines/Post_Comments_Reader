import Combine
import SwiftUI

struct EmailSignInView: View {
  @ObservedObject var model: SignInViewModel
  let onBack: () -> Void
  private let ticker = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

  var body: some View {
    VStack(alignment: .leading, spacing: 0) {
      DSNavBar(title: "", horizontalInsetPt: 0, onBack: onBack)
      VStack(alignment: .leading, spacing: 6) {
        Text("邮箱登录或注册").dsText(.marketingTitle).foregroundStyle(DSColor.foreground)
        Text("未注册的邮箱将自动创建账号").dsText(.listRow).foregroundStyle(DSColor.mutedForeground)
      }
      .padding(.top, 16)
      VStack(alignment: .leading, spacing: 24) {
        emailField
        codeField
        #if DEBUG
          if model.supportsDebugPasswordSignIn {
            debugTestAccountsSection
          }
        #endif
      }
      .padding(.top, 32)
      Spacer(minLength: 24)
      Button {
        Task { await model.confirm() }
      } label: {
        Text("继续").frame(maxWidth: .infinity)
      }
      .buttonStyle(.ds(.primary))
      .disabled(!model.canConfirm)
      .accessibilityIdentifier("signin.confirmButton")
    }
    .padding(.horizontal, 20)
    .padding(.bottom, 20)
    // The clock only moves while a resend lock is running; otherwise the page has nothing to redraw.
    .onReceive(ticker) { _ in if model.isResendLocked { model.tick() } }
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
          .accessibilityIdentifier("signin.emailField")
        sendControl
      }
      .padding(.leading, 16).padding(.trailing, 8)
      .frame(minHeight: 56)
      .background(DSColor.card, in: RoundedRectangle(cornerRadius: DSRadius.inset))
      errorLine(for: .email)
    }
  }

  @ViewBuilder private var sendControl: some View {
    if model.isResendLocked {
      Text(model.countdownText)
        .dsText(.body).monospacedDigit().foregroundStyle(DSColor.mutedForeground)
        .padding(.horizontal, 12)
        .accessibilityLabel("验证码剩余有效时间")
    } else {
      Button(model.isCodeSent ? String(appLocalized: "重新获取") : String(appLocalized: "获取验证码")) {
        Task { await model.requestCode() }
      }
      .buttonStyle(DSPillStyle())
      .disabled(!model.canRequestCode)
      .accessibilityIdentifier("signin.sendCodeButton")
    }
  }

  private var codeField: some View {
    VStack(alignment: .leading, spacing: 8) {
      Text("验证码").dsText(.secondary).foregroundStyle(DSColor.mutedForeground)
      CodeSlotsView(code: $model.code, isDisabled: !model.isCountingDown)
      if model.error?.target == .code {
        errorLine(for: .code)
      } else if let hint = model.codeHint {
        Text(hint).dsText(.secondary)
          .foregroundStyle(model.isCodeExpired ? DSColor.destructive : DSColor.mutedForeground)
      }
      #if DEBUG
        if let previewCode = model.devPreviewCode {
          Button {
            model.fillDevPreviewCode()
          } label: {
            HStack(spacing: 6) {
              Text("开发验证码：\(previewCode)")
                .dsText(.secondary).monospacedDigit()
              Text("点击填入")
                .dsText(.secondary).fontWeight(.semibold)
            }
            .foregroundStyle(DSColor.primary)
            .padding(.horizontal, 12).padding(.vertical, 8)
            .background(DSColor.card, in: Capsule())
          }
          .buttonStyle(.plain)
        }
      #endif
    }
  }

  @ViewBuilder private func errorLine(for target: SignInErrorTarget) -> some View {
    if let error = model.error, error.target == target, !error.message.isEmpty {
      Text(error.message).dsText(.secondary).foregroundStyle(DSColor.destructive)
        .accessibilityAddTraits(.updatesFrequently)
    }
  }

  #if DEBUG
    private var debugTestAccountsSection: some View {
      let columns = [GridItem(.adaptive(minimum: 112), spacing: 8)]
      return VStack(alignment: .leading, spacing: 8) {
        Text("已注册测试账号直登（Debug）")
          .dsText(.caption).foregroundStyle(DSColor.mutedForeground)
        LazyVGrid(columns: columns, alignment: .leading, spacing: 8) {
          ForEach(DebugTestAccountPreset.defaults) { preset in
            Button {
              Task {
                await model.signInWithDebugAccount(email: preset.email, password: preset.password)
              }
            } label: {
              Text(preset.label)
                .dsText(.caption).fontWeight(.medium)
                .foregroundStyle(DSColor.primary)
                .lineLimit(1).minimumScaleFactor(0.85)
                .frame(maxWidth: .infinity, minHeight: 36)
                .padding(.horizontal, 10)
                .background(DSColor.card, in: Capsule())
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .disabled(model.isBusy)
          }
          if model.isEmailValid {
            Button {
              Task { await model.signInWithDebugAccount(email: model.email) }
            } label: {
              Text("当前邮箱密码直登")
                .dsText(.caption).fontWeight(.medium)
                .foregroundStyle(DSColor.foreground)
                .lineLimit(1).minimumScaleFactor(0.85)
                .frame(maxWidth: .infinity, minHeight: 36)
                .padding(.horizontal, 10)
                .background(DSColor.card, in: Capsule())
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
            .disabled(model.isBusy)
          }
        }
      }
    }
  #endif
}
