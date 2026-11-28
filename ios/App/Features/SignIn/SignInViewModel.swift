import Foundation
import SharedKit

@MainActor
final class SignInViewModel: ObservableObject {
  static let codeLength = 6

  @Published var email = "" {
    didSet { if email != oldValue { resetCodeStep() } }
  }
  @Published var code = "" {
    didSet {
      let digits = String(code.filter(\.isNumber).prefix(Self.codeLength))
      if digits != code { code = digits }
      if code != oldValue, error?.target == .code { error = nil }
    }
  }
  @Published private(set) var challenge: EmailCodeChallenge?
  @Published private(set) var nowEpochMs: Int64
  @Published private(set) var isBusy = false
  @Published private(set) var error: SignInError?
  @Published var isRegionMismatchAlertPresented = false
  @Published var sessionExpiredNotice: String?

  /// Survives an email edit, so changing the address cannot shortcut the resend lock.
  private var resendLock: ResendCountdown?
  private let authenticator: any AccountAuthenticating
  private let epochMsProvider: @Sendable () -> Int64

  init(
    authenticator: any AccountAuthenticating,
    epochMsProvider: @escaping @Sendable () -> Int64
  ) {
    self.authenticator = authenticator
    self.epochMsProvider = epochMsProvider
    nowEpochMs = epochMsProvider()
  }

  /// The usual practical email pattern (RFC 5322 subset): dot-separated local part, domain labels of
  /// 1-63 letters, digits or inner hyphens, and a top-level domain of 2-63 letters.
  static let emailPattern =
    #"^[A-Za-z0-9_%+\-]+(\.[A-Za-z0-9_%+\-]+)*@([A-Za-z0-9]([A-Za-z0-9\-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$"#
  var isEmailValid: Bool { email.range(of: Self.emailPattern, options: .regularExpression) != nil }
  var isCodeSent: Bool { challenge != nil }
  var remainingSec: Int { resendLock?.remainingSec(nowEpochMs: nowEpochMs) ?? 0 }
  var isResendLocked: Bool { remainingSec > 0 }
  var isCountingDown: Bool { isCodeSent && isResendLocked }
  var isCodeExpired: Bool { isCodeSent && !isResendLocked }
  var canRequestCode: Bool { isEmailValid && !isBusy && !isResendLocked }
  var canConfirm: Bool { isCountingDown && code.count == Self.codeLength && !isBusy }

  /// Display form of the remaining time, mm:ss.
  var countdownText: String { String(format: "%02d:%02d", remainingSec / 60, remainingSec % 60) }

  #if DEBUG
    var devPreviewCode: String? {
      guard isCountingDown, let preview = challenge?.devPreviewCode, !preview.isEmpty else {
        return nil
      }
      return preview
    }

    func fillDevPreviewCode() {
      guard let preview = devPreviewCode else { return }
      code = preview
    }

    var supportsDebugPasswordSignIn: Bool {
      authenticator is any DebugPasswordSignInSupporting
    }

    func signInWithDebugAccount(email targetEmail: String, password: String = "test123456") async {
      guard let debugAuth = authenticator as? any DebugPasswordSignInSupporting, !isBusy else {
        return
      }
      email = targetEmail
      await perform(.email) { () async throws(SignInFailure) in
        _ = try await debugAuth.signInWithPassword(email: targetEmail, password: password)
      }
    }
  #endif

  /// Hint under the code slots; the validity minutes come from the issued challenge.
  var codeHint: String? {
    guard let challenge else { return String(appLocalized: "请先获取验证码") }
    if isCodeExpired { return String(appLocalized: "验证码已过期，请重新获取") }
    return String(appLocalized: "验证码已发送，\(challenge.resendCooldownSec / 60) 分钟内有效")
  }

  func tick() { nowEpochMs = epochMsProvider() }

  func requestCode() async {
    guard canRequestCode else { return }
    await perform(.email) { [self] () async throws(SignInFailure) in
      let issued = try await authenticator.requestEmailCode(email: email)
      code = ""
      challenge = issued
      resendLock = issued.countdown
      tick()
    }
  }

  func confirm() async {
    guard canConfirm else { return }
    await perform(.code) { [self] () async throws(SignInFailure) in
      _ = try await authenticator.confirmEmailCode(email: email, code: code)
    }
  }

  func finishApple(_ outcome: AppleSignInOutcome) async {
    switch outcome {
    case .cancelled:
      error = nil
    case .failed:
      error = SignInError(target: .apple, message: String(appLocalized: "Apple 登录失败，请重试"))
    case .granted(let credential):
      await perform(.apple) { [self] () async throws(SignInFailure) in
        _ = try await authenticator.signInWithApple(credential: credential)
      }
    }
  }

  func handleRegionMismatchRegisterNow() {
    isRegionMismatchAlertPresented = false
    email = ""
    code = ""
    challenge = nil
    error = nil
  }

  func handleRegionMismatchConfirm() {
    isRegionMismatchAlertPresented = false
    error = nil
  }

  private func perform(
    _ target: SignInErrorTarget,
    _ work: () async throws(SignInFailure) -> Void
  ) async {
    isBusy = true
    defer { isBusy = false }
    do {
      try await work()
      error = nil
    } catch {
      if error == .regionMismatch {
        self.error = nil
        isRegionMismatchAlertPresented = true
      } else {
        self.error = Self.describe(error, fallback: target)
      }
    }
  }

  private func resetCodeStep() {
    challenge = nil
    code = ""
    error = nil
  }

  private static let fallbackFailureMessages: [SignInFailure: String.LocalizationValue] = [
    .tooManyRequests: "操作太频繁，请稍后再试",
    .networkUnavailable: "网络不可用，请检查网络后重试",
    .serviceUnavailable: "服务暂时不可用，请稍后重试",
    .endpointMismatch: "服务接口版本不匹配，请更新应用或稍后重试",
    .securityCheckFailed: "安全连接校验失败，请检查系统时间或网络代理",
    .rejected: "登录被拒绝，请重试",
  ]

  private static func describe(_ failure: SignInFailure, fallback: SignInErrorTarget)
    -> SignInError?
  {
    switch failure {
    case .cancelled: return nil
    case .invalidEmail: return SignInError(target: .email, message: String(appLocalized: "邮箱格式不正确"))
    case .invalidCode:
      return SignInError(target: .code, message: String(appLocalized: "验证码不正确，请重新输入"))
    case .codeExpired:
      return SignInError(target: .code, message: String(appLocalized: "验证码已过期，请重新获取"))
    default:
      let key = fallbackFailureMessages[failure] ?? "登录被拒绝，请重试"
      return SignInError(target: fallback, message: String(appLocalized: key))
    }
  }
}
