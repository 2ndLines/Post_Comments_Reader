import Foundation
import SharedKit

/// Where an error message is drawn: directly under the control that failed.
enum SignInErrorTarget: Equatable {
  case email, code, apple
}

enum AppleSignInOutcome: Sendable {
  case granted(AppleSignInCredential)
  case cancelled
  case failed
}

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
    }
  }
  @Published private(set) var challenge: EmailCodeChallenge?
  @Published private(set) var nowEpochMs: Int64
  @Published private(set) var isBusy = false
  @Published private(set) var error: (target: SignInErrorTarget, message: String)?

  private let authenticator: any AccountAuthenticating
  private let clock: @Sendable () -> Int64

  init(authenticator: any AccountAuthenticating, clock: @escaping @Sendable () -> Int64) {
    self.authenticator = authenticator
    self.clock = clock
    nowEpochMs = clock()
  }

  var isEmailValid: Bool { email.range(of: #"^\S+@\S+\.\S+$"#, options: .regularExpression) != nil }
  var isCodeSent: Bool { challenge != nil }
  var remainingSec: Int { challenge?.countdown.remainingSec(nowEpochMs: nowEpochMs) ?? 0 }
  var isCountingDown: Bool { isCodeSent && remainingSec > 0 }
  var isCodeExpired: Bool { isCodeSent && remainingSec == 0 }
  var canRequestCode: Bool { isEmailValid && !isBusy && !isCountingDown }
  var canConfirm: Bool { isCountingDown && code.count == Self.codeLength && !isBusy }

  /// Display form of the remaining time, mm:ss.
  var countdownText: String { String(format: "%02d:%02d", remainingSec / 60, remainingSec % 60) }

  func tick() { nowEpochMs = clock() }

  func requestCode() async {
    guard canRequestCode else { return }
    isBusy = true
    defer { isBusy = false }
    do {
      let issued = try await authenticator.requestEmailCode(email: email)
      code = ""
      error = nil
      challenge = issued
      tick()
    } catch {
      self.error = Self.describe(error, target: .email)
    }
  }

  func confirm() async {
    guard canConfirm else { return }
    isBusy = true
    defer { isBusy = false }
    do {
      _ = try await authenticator.confirmEmailCode(email: email, code: code)
      error = nil
    } catch {
      self.error = Self.describe(error, target: .code)
    }
  }

  func finishApple(_ outcome: AppleSignInOutcome) async {
    switch outcome {
    case .cancelled:
      error = nil
    case .failed:
      error = (.apple, "Apple 登录失败，请重试")
    case .granted(let credential):
      isBusy = true
      defer { isBusy = false }
      do {
        _ = try await authenticator.signInWithApple(credential: credential)
        error = nil
      } catch {
        self.error = Self.describe(error, target: .apple)
      }
    }
  }

  private func resetCodeStep() {
    challenge = nil
    code = ""
    error = nil
  }

  private static func describe(_ failure: SignInFailure, target: SignInErrorTarget)
    -> (target: SignInErrorTarget, message: String)
  {
    switch failure {
    case .invalidEmail: return (.email, "邮箱格式不正确")
    case .invalidCode: return (.code, "验证码不正确，请重新输入")
    case .codeExpired: return (.code, "验证码已过期，请重新获取")
    case .tooManyRequests: return (target, "操作太频繁，请稍后再试")
    case .networkUnavailable: return (target, "网络不可用，请检查网络后重试")
    case .cancelled: return (target, "")
    case .rejected: return (target, "登录被拒绝，请重试")
    }
  }
}
